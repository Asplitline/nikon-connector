import { computed, effect, safeArea, Scroll, signal, Text, untracked, View } from "nsh";
import { t } from "nsh/i18n";
import chart from "../../assets/icons/chart-column.svg";
import check from "../../assets/icons/check.svg";
import { formatCount, formatPercent, formatShortDay } from "../domain/format";
import { displayFile } from "../domain/photo";
import { type Bucket, type Dimension, pickRate, shootingStats } from "../domain/stats";
import { starsLabel } from "../library/actions";
import { photos, verifiedLink } from "../library/library";
import { marks } from "../library/marks";
import { measure, measuring, shootingInfoOf } from "../library/shootingInfo";
import { Chip, ChipRow } from "../ui/Chip";
import { behindBar, PAGE_FADE, TITLE_FADE } from "../ui/edges";
import { EmptyState } from "../ui/EmptyState";
import { Group, GroupCell, Row } from "../ui/List";
import { Meter } from "../ui/Meter";
import { Page } from "../ui/Page";

const DIMENSIONS: readonly Dimension[] = ["lens", "focalLength", "aperture", "shutter", "iso"];
const STARS = [5, 4, 3, 2, 1, 0];

const photoCount = (count: number) => t("library.count", { count: formatCount(count) });

/** 这次哪类照片选用得多。 */
export function StatsScreen() {
  const stats = computed(() => shootingStats(photos(), marks(), (photo) => shootingInfoOf(displayFile(photo))));
  const dimension = signal<Dimension>("lens");
  effect(() => {
    const link = verifiedLink();
    const all = photos();
    if (link) return untracked(() => measure(link, all));
  });

  /** 一张都没选用时，开头那句已经说了，不再每行写一遍 0%。 */
  const pickedShare = (bucket: Bucket) =>
    stats().picked > 0 ? [t("stats.picked", { rate: formatPercent(pickRate(bucket)) })] : [];

  const range = () => {
    const { from, to, total } = stats();
    if (!from || !to) return photoCount(total);
    const count = formatCount(total);
    const [first, last] = [formatShortDay(from), formatShortDay(to)];
    return first === last ? t("stats.day", { from: first, count }) : t("stats.range", { from: first, to: last, count });
  };
  const measuredNote = () => {
    const { measured, total } = stats();
    if (measured >= total) return undefined;
    const values = { done: formatCount(measured), total: formatCount(total) };
    if (measuring()) return t("stats.measuring", values);
    return t(verifiedLink() ? "stats.partly" : "stats.measured", values);
  };
  const buckets = () => stats().dimensions[dimension()];
  const longest = () => Math.max(1, ...buckets().map((bucket) => bucket.total));
  const mostStars = () => Math.max(1, ...stats().ratings);
  const watched = () =>
    [
      { title: t("stats.slowShutter"), detail: t("stats.slowShutterDetail"), bucket: stats().slowShutter },
      { title: t("stats.highIso"), detail: t("stats.highIsoDetail"), bucket: stats().highIso },
    ].filter(({ bucket }) => bucket.total > 0);

  return (
    <Page title={t("stats.title")} grouped>
      <If
        when={stats().total > 0}
        else={<EmptyState icon={chart} title={t("stats.emptyTitle")} body={t("stats.emptyBody")} />}
      >
        <Scroll
          testID="stats"
          class="flex-1"
          contentClass="w-full max-w-xl gap-6 self-center px-4 pt-4"
          contentStyle={{ paddingBottom: behindBar(safeArea().bottom) + 24 }}
          fadingEdgeLength={PAGE_FADE}
          style={{ maskImage: TITLE_FADE }}
        >
          <View class="gap-1 px-4">
            <Text role="header" class="text-2xl font-semibold text-foreground">
              {stats().picked > 0
                ? t("stats.summary", { picked: formatCount(stats().picked), rate: formatPercent(pickRate(stats())) })
                : t("stats.none")}
            </Text>
            <Text class="text-base text-muted-foreground">{range()}</Text>
          </View>
          <Group title={t("stats.ratings")}>
            <GroupCell class="gap-3">
              <Each of={STARS}>
                {(stars, index) => (
                  <Meter
                    label={starsLabel(stars())}
                    values={[photoCount(stats().ratings[stars()])]}
                    length={stats().ratings[stars()] / mostStars()}
                    // 没打星的往往最多，不用强调色，免得盖过打了星的
                    share={stars() === 0 ? 0 : undefined}
                    order={index()}
                  />
                )}
              </Each>
            </GroupCell>
          </Group>
          <Group title={t("stats.dimension")} footer={measuredNote()}>
            <GroupCell class="px-0 pt-2">
              <ChipRow>
                <Each of={DIMENSIONS}>
                  {(value) => (
                    <Chip
                      selected={dimension() === value()}
                      icon={check}
                      label={t(`stats.${value()}`)}
                      onPress={() => dimension.set(value())}
                    />
                  )}
                </Each>
              </ChipRow>
              <View class="gap-4 px-4 pt-2">
                <Each of={buckets()} key={(bucket) => `${dimension()}:${bucket.label}`}>
                  {(bucket, index) => (
                    <Meter
                      label={bucket().label}
                      values={[...pickedShare(bucket()), photoCount(bucket().total)]}
                      length={bucket().total / longest()}
                      share={pickRate(bucket())}
                      order={index()}
                    />
                  )}
                </Each>
              </View>
            </GroupCell>
          </Group>
          <If when={watched().length > 0}>
            <Group title={t("stats.watch")}>
              <Each of={watched()} key={(item) => item.title}>
                {(item) => (
                  <Row
                    title={item().title}
                    detail={[item().detail, ...pickedShare(item().bucket)].join(" · ")}
                    value={photoCount(item().bucket.total)}
                  />
                )}
              </Each>
            </Group>
          </If>
        </Scroll>
      </If>
    </Page>
  );
}
