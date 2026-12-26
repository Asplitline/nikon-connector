// 只给 walkthrough.test.ts 用：连着假相机，1、2 选用，3 收藏而且存过，1 打 4 星，N-RAW 视频打 5 星
import { mount, Storage, View } from "nsh";
import { photoId } from "../domain/photo";
import { file } from "../domain/testing";
import type { MarkFilter } from "../domain/view";
import { ANDROID, applyPlatformTheme } from "../theme";
import { restoreTransfers } from "../transfer/transfers";
import { Button } from "../ui/Button";
import { Toaster } from "../ui/Toast";
import { setMarkFilter, startSelecting, stopSelecting } from "./browse";
import { FilterBar } from "./FilterBar";
import { LibraryStatus } from "./LibraryStatus";
import { photos } from "./library";
import { setFavorite, setRating, setVerdict } from "./marks";
import { connect, fakeCamera, until } from "./testing";

applyPlatformTheme();
const SERIAL = "3000050";
const files = ["DSC_0001.JPG", "DSC_0002.JPG", "DSC_0003.JPG", "DSC_0004.NEV"].map((name) => file(name));
const [one, two, three, video] = files.map(photoId);
const saved = { serial: SERIAL, photoId: three, kind: "jpeg", fileKey: files[2].key, fileName: files[2].fileName };

async function start(): Promise<void> {
  const row = { ...saved, id: `${three}#jpeg`, bytes: files[2].bytes, capturedAt: null, state: "saved", failure: null, savedAt: 1 };
  await Storage.setItem("transfers", JSON.stringify([row]));
  await restoreTransfers();
  connect(fakeCamera(SERIAL, files).link);
  await until(() => photos().length === files.length);
  setVerdict([one, two], "picked");
  setFavorite([three], true);
  setRating([one], 4);
  setRating([video], 5);
  setMarkFilter("picked");
}
void start();

const FILTERS: [string, MarkFilter][] = [
  ["选用", "picked"],
  ["舍弃", "rejected"],
  ["收藏", "favorite"],
  ["四星", "stars4"],
  ["五星", "stars5"],
  ["未打标", "unmarked"],
  ["全部", "all"],
];
mount(() => (
  <View class="flex-1 bg-background pt-16">
    <If when={ANDROID}>
      <LibraryStatus />
    </If>
    <Each of={FILTERS}>
      {(item) => <Button size="sm" label={`看${item()[0]}`} onPress={() => setMarkFilter(item()[1])} />}
    </Each>
    <Button size="sm" label="也收藏视频" onPress={() => setFavorite([video], true)} />
    <Button size="sm" label="开始多选" onPress={() => startSelecting()} />
    <Button size="sm" label="结束多选" onPress={() => stopSelecting()} />
    <If when={!ANDROID}>
      <FilterBar />
    </If>
    <Toaster offset={0} />
  </View>
));
