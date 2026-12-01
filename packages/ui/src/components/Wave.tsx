import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import "../foundations.css";
import "./wave.css";

/** One bar and the gap after it, in px: what a filling wave counts its bars by. */
const BAR_PITCH = 5;

const levelOf = (level: number | undefined) => ({ "--_level": Math.min(1, Math.max(0, level ?? 0)).toFixed(3) }) as CSSProperties;

/**
 * Voice level bars, newest on the right. `levels` are 0 to 1, one per bar; 24 bars fit a recording's row in the capsule, 16 beside a
 * line. `tone`: violet ink, or the surface's own, as on the capsule's glass, where the colour is left to what stands for the words.
 * `fill`: the wave takes all the room its row leaves it, with as many bars as fit, each showing the level of its share of `levels`
 * (the newest still on the right).
 *
 * `other`: a second voice, such as the other side of a call, drawn in the same row: `levels` grow up from the middle line and `other` grow
 * down from it in violet (in the secondary ink when `tone` is violet already), so that each side shows it is heard, however loud the other
 * is. It is read as `levels` is, one per bar, newest on the right.
 */
export function Wave({
  levels,
  other,
  tone = "accent",
  fill = false,
}: {
  levels: readonly number[];
  other?: readonly number[];
  tone?: "accent" | "ink";
  fill?: boolean;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [count, setCount] = useState(levels.length);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!fill || !el) return;
    const measure = () => setCount(Math.max(levels.length, Math.floor((el.getBoundingClientRect().width + 2) / BAR_PITCH)));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [fill, levels.length]);
  const spread = (series: readonly number[]) =>
    fill && series.length > 0 ? Array.from({ length: count }, (_, i) => series[Math.floor((i * series.length) / count)] ?? 0) : series;
  const bars = spread(levels);
  const others = other ? spread(other) : null;
  return (
    <span ref={ref} className="av-wave" data-tone={tone} data-fill={fill ? "" : undefined} data-pair={others ? "" : undefined} aria-hidden="true">
      {others
        ? bars.map((level, i) => (
            <span key={i} className="av-wave-pair">
              <i style={levelOf(level)} />
              <i data-side="other" style={levelOf(others[others.length - bars.length + i])} />
            </span>
          ))
        : bars.map((level, i) => <i key={i} style={levelOf(level)} />)}
    </span>
  );
}
