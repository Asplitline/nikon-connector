import { mount, Scroll, signal, Text, View } from "nsh";
import { FullView } from "nikon-link";

/** 只给 fullView.test.ts 用：一张放大着的照片，把滚动内容有多大写在旁边。 */
function Fixture() {
  const settled = signal(false);
  const content = signal("");
  return (
    <View class="flex-1">
      <Text testID="content">{content()}</Text>
      <Text testID="settled">{settled() ? "好了" : "等着"}</Text>
      <Scroll
        testID="photo"
        style={{ width: 300, height: 100 }}
        minimumZoomScale={1}
        maximumZoomScale={5}
        centerContent
        onScroll={({ contentSize }) => content.set(`${contentSize.width}x${contentSize.height}`)}
      >
        <View style={{ width: 300, height: 200 }}>
          <FullView
            path="assets/demo/coast.jpg"
            width={300}
            zoom={3}
            visible={{ x: 0, y: 0, width: 1, height: 1 }}
            onSettle={() => settled.set(true)}
          />
        </View>
      </Scroll>
    </View>
  );
}

mount(() => <Fixture />);
