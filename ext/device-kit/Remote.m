#import <CoreBluetooth/CoreBluetooth.h>

// ML-L7 remote mode. Wire format reference: github.com/gkoh/furble, NikonRemote.
static CBUUID *nikon(NSString *code) {
    return [CBUUID UUIDWithString:[@"0000" stringByAppendingFormat:@"%@-3dd4-4255-8d62-6dc7b9bd5561", code]];
}

typedef NS_ENUM(int, RemoteState) {
    Idle, Searching, Ready, Shooting, Failed, Unavailable
};

static _Atomic(int) currentState;

@interface NikonRemote : NSObject <CBCentralManagerDelegate, CBPeripheralDelegate>
@property(nonatomic, strong) CBCentralManager *manager;
@property(nonatomic, strong) CBPeripheral *camera;
@property(nonatomic, strong) CBCharacteristic *pairing;
@property(nonatomic, strong) CBCharacteristic *trigger;

@property(nonatomic) NSInteger stage;
@property(nonatomic) BOOL releasing;
@property(nonatomic, strong) NSTimer *timer;
@end

@implementation NikonRemote
- (void)finish:(RemoteState)state {
    [self.timer invalidate];
    [self.manager stopScan];
    self.manager.delegate = nil;
    self.camera.delegate = nil;
    if (self.camera) [self.manager cancelPeripheralConnection:self.camera];
    self.camera = nil;
    self.manager = nil;
    self.pairing = nil;
    self.trigger = nil;
    currentState = state;
}
- (void)timeoutAfter:(double)seconds {
    [self.timer invalidate];
    self.timer = [NSTimer scheduledTimerWithTimeInterval:seconds repeats:NO block:^(NSTimer *timer) {
        [self finish:Failed];
    }];
}
- (void)start {
    if (self.manager) return;
    currentState = Searching;
    self.stage = 0;
    self.manager = [[CBCentralManager alloc] initWithDelegate:self queue:nil];
    [self timeoutAfter:30];
}
- (void)centralManagerDidUpdateState:(CBCentralManager *)central {
    if (central != self.manager || central.state == CBManagerStateUnknown) return;
    if (central.state != CBManagerStatePoweredOn) {
        [self finish:Unavailable];
        return;
    }
    [central scanForPeripheralsWithServices:@[nikon(@"de00")] options:nil];
}
- (void)centralManager:(CBCentralManager *)central didDiscoverPeripheral:(CBPeripheral *)device
    advertisementData:(NSDictionary *)advertisement RSSI:(NSNumber *)rssi {
    if (central != self.manager || self.camera) return;
    NSData *data = advertisement[CBAdvertisementDataManufacturerDataKey];
    const uint8_t *bytes = data.bytes;
    if (data.length < 2 || bytes[0] != 0x99 || bytes[1] != 3) return;
    [central stopScan];
    self.camera = device;
    device.delegate = self;
    [central connectPeripheral:device options:nil];
}
- (void)centralManager:(CBCentralManager *)central didConnectPeripheral:(CBPeripheral *)device {
    if (device == self.camera) [device discoverServices:@[nikon(@"de00")]];
}
- (void)centralManager:(CBCentralManager *)central didFailToConnectPeripheral:(CBPeripheral *)device error:(NSError *)error {
    if (central == self.manager) [self finish:Failed];
}
- (void)centralManager:(CBCentralManager *)central didDisconnectPeripheral:(CBPeripheral *)device error:(NSError *)error {
    if (central == self.manager) [self finish:Failed];
}
- (void)peripheral:(CBPeripheral *)device didDiscoverServices:(NSError *)error {
    if (error || !device.services.count) return [self finish:Failed];
    [device discoverCharacteristics:@[nikon(@"2083"), nikon(@"2084"), nikon(@"2087")]
                         forService:device.services.firstObject];
}
- (void)peripheral:(CBPeripheral *)device didDiscoverCharacteristicsForService:(CBService *)service error:(NSError *)error {
    CBCharacteristic *events = nil;
    for (CBCharacteristic *item in service.characteristics) {
        if ([item.UUID isEqual:nikon(@"2084")]) events = item;
        if ([item.UUID isEqual:nikon(@"2087")]) self.pairing = item;
        if ([item.UUID isEqual:nikon(@"2083")]) self.trigger = item;
    }
    if (error || !events || !self.pairing || !self.trigger) return [self finish:Failed];
    [device setNotifyValue:YES forCharacteristic:events];
}
- (void)peripheral:(CBPeripheral *)device didUpdateNotificationStateForCharacteristic:(CBCharacteristic *)item error:(NSError *)error {
    if (error || !item.isNotifying) return [self finish:Failed];
    if (item != self.pairing) {
        [device setNotifyValue:YES forCharacteristic:self.pairing];
        return;
    }
    NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
    NSData *identity = [defaults dataForKey:@"nikonRemoteID"];
    uint8_t request[17] = {1};
    request[8] = 1;
    if (identity.length != 8) {
        arc4random_buf(request + 10, 7);
        request[9] = 1;
        [defaults setObject:[NSData dataWithBytes:request + 9 length:8] forKey:@"nikonRemoteID"];
    } else {
        [identity getBytes:request + 9 length:8];
    }
    self.stage = 2;
    [device writeValue:[NSData dataWithBytes:request length:17] forCharacteristic:item type:CBCharacteristicWriteWithResponse];
}
- (void)peripheral:(CBPeripheral *)device didUpdateValueForCharacteristic:(CBCharacteristic *)item error:(NSError *)error {
    if (item != self.pairing || !self.stage) return;
    const uint8_t *bytes = item.value.bytes;
    if (error || item.value.length != 17 || bytes[0] != self.stage) return [self finish:Failed];
    for (int i = 1; i < (self.stage == 2 ? 17 : 9); i++) {
        if (bytes[i]) return [self finish:Failed];
    }
    if (self.stage == 2) {
        uint8_t reply[17] = {3};
        self.stage = 4;
        [device writeValue:[NSData dataWithBytes:reply length:17] forCharacteristic:item type:CBCharacteristicWriteWithResponse];
    } else {
        self.stage = 0;
        [self.timer invalidate];
        currentState = Ready;
    }
}
- (void)shutter:(BOOL)releaseButton {
    self.releasing = releaseButton;
    uint8_t command[] = {2, releaseButton ? 0 : 2};
    [self.camera writeValue:[NSData dataWithBytes:command length:2] forCharacteristic:self.trigger type:CBCharacteristicWriteWithResponse];
}
- (void)peripheral:(CBPeripheral *)device didWriteValueForCharacteristic:(CBCharacteristic *)item error:(NSError *)error {
    if (error) return [self finish:Failed];
    if (item != self.trigger) return;
    if (!self.releasing) {
        [self shutter:YES];
    } else {
        [self.timer invalidate];
        currentState = Ready;
    }
}
@end

static NikonRemote *remote;
void nikon_remote_action(int action) {
    dispatch_async(dispatch_get_main_queue(), ^{
        if (!remote) remote = [NikonRemote new];
        if (action == 0) [remote finish:Idle];
        if (action == 1) [remote start];
        if (action == 2 && currentState == Ready) {
            currentState = Shooting;
            [remote timeoutAfter:5];
            [remote shutter:NO];
        }
    });
}

int nikon_remote_status(void) {
    return currentState;
}
