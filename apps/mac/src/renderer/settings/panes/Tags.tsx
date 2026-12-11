// Settings → General → Tags: the list agents choose tags from (the library's tags.md), and the tags held for the owner because an agent
// used one that isn't on it, each with Accept (it joins the list and goes back on its pages) and Drop (declined from then on). Without a
// list, one row offers to start one from the tags the pages share. Each change is one call to main (`settings.tagList`), whose refusal
// is told by the window's Notice (`attemptChange`).
import { Button, Group, GroupRow, Row } from "@avanzel/ui";
import { useState, type ReactNode } from "react";
import type { LibraryInfo, TagListOp } from "../../../shared/ipc.ts";
import {
  ACCEPT_TAG,
  DROP_TAG,
  heldTagLine,
  NO_TAG_LIST_LABEL,
  NO_TAG_LIST_LINE,
  START_TAG_LIST,
  tagListLine,
  TAGS_LABEL,
  TAGS_NOTE,
  TAGS_WAITING_NONE,
} from "../copy.ts";
import type { PaneProps } from "../parts.tsx";

const api = window.avanzel.settings;

/** The Tags group, for a library that exists: `tagList` is `LibraryInfo.tagList`. */
export function Tags(props: PaneProps & { tagList: LibraryInfo["tagList"] }): ReactNode {
  const { tagList, onChange, attempt } = props;
  // The change on its way, so its buttons wait and no second change is sent meanwhile.
  const [busy, setBusy] = useState<string | null>(null);
  const send = async (op: TagListOp, key: string) => {
    if (busy !== null) return;
    setBusy(key);
    try {
      const next = await attempt(() => api.tagList(op));
      if (next) onChange(next);
    } finally {
      setBusy(null);
    }
  };
  if (tagList === null) {
    return (
      <Group label={TAGS_LABEL} note={TAGS_NOTE}>
        <GroupRow label={NO_TAG_LIST_LABEL} description={NO_TAG_LIST_LINE}>
          <Button size="small" variant="secondary" busy={busy === "start"} onClick={() => void send({ op: "start" }, "start")}>
            {START_TAG_LIST}
          </Button>
        </GroupRow>
      </Group>
    );
  }
  return (
    <Group label={TAGS_LABEL} note={TAGS_NOTE}>
      <GroupRow label={tagListLine(tagList.tags)} description={tagList.proposed.length === 0 ? TAGS_WAITING_NONE : undefined} />
      {tagList.proposed.map(({ tag, pages }) => (
        <GroupRow key={tag} label={tag} description={heldTagLine(pages)}>
          <Row gap={8}>
            <Button size="small" variant="secondary" busy={busy === `accept ${tag}`} disabled={busy !== null && busy !== `accept ${tag}`} onClick={() => void send({ op: "accept", tag }, `accept ${tag}`)}>
              {ACCEPT_TAG}
            </Button>
            <Button size="small" variant="quiet" busy={busy === `decline ${tag}`} disabled={busy !== null && busy !== `decline ${tag}`} onClick={() => void send({ op: "decline", tag }, `decline ${tag}`)}>
              {DROP_TAG}
            </Button>
          </Row>
        </GroupRow>
      ))}
    </Group>
  );
}
