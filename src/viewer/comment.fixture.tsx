// 只给 infoPull.test.ts 用：可以换照片，也可以让同一张换成新读到的对象
import { mount, signal, Text, View } from "nsh";
import { photo } from "../domain/testing";
import { mark } from "../library/marks";
import { applyPlatformTheme } from "../theme";
import { Button } from "../ui/Button";
import { CommentGroup } from "./PhotoInfo";

applyPlatformTheme();
const NAMES = ["DSC_0001", "DSC_0002"];
const [first, second] = NAMES.map((name) => photo(name));
const shown = signal(first);
mount(() => (
  <View class="flex-1 bg-background pt-16">
    <Button size="sm" label="重新读到这张" onPress={() => shown.set(photo(NAMES[0]))} />
    <Button size="sm" label="看下一张" onPress={() => shown.set(second)} />
    <Text>{`第一张：${mark(first.id).comment || "没有"}`}</Text>
    <Text>{`第二张：${mark(second.id).comment || "没有"}`}</Text>
    <CommentGroup photo={shown()} />
  </View>
));
