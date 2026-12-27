import { effect, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { BluetoothRemote } from "device-kit";
import { Button } from "../ui/Button";

enum State { Idle, Searching, Ready, Shooting, Failed, Unavailable }

export function BluetoothShutter() {
  const state = signal<State>(State.Idle);
  const active = () => state() >= State.Searching && state() <= State.Shooting;
  const command = (action: number, next: State) => {
    state.set(next);
    BluetoothRemote.action(action);
  };
  effect(() => {
    if (!active()) return;
    let live = true;
    const timer = setInterval(async () => {
      try {
        const next = await BluetoothRemote.status();
        if (live) state.set(next);
      } catch {
        if (live) command(0, State.Failed);
      }
    }, 300);
    return () => {
      live = false;
      clearInterval(timer);
    };
  });
  effect(() => () => BluetoothRemote.action(0));

  return (
    <View class="gap-2">
      <If when={active()} else={
        <Button label={t("remote.connect")} variant="secondary" onPress={() => command(1, State.Searching)} />
      }>
        <If when={state() !== State.Searching}>
          <Button label={t("remote.fire")} busy={state() === State.Shooting}
            onPress={() => command(2, State.Shooting)} />
        </If>
        <Button variant="plain" disabled={state() === State.Shooting}
          label={state() === State.Searching ? t("remote.cancel") : t("remote.disconnect")}
          onPress={() => command(0, State.Idle)} />
      </If>
      <If when={state() === State.Failed || state() === State.Searching || state() === State.Unavailable}>
        <Text class="text-sm text-muted-foreground">
          {state() === State.Unavailable ? t("remote.permission") :
            state() === State.Failed ? t("remote.failed") : t("remote.search")}
        </Text>
      </If>
    </View>
  );
}
