import { expandGithubEmojiAliases } from "@t3tools/client-runtime/pull-request-markdown";
import { pingEmojiIn } from "@t3tools/client-runtime/state/ping-emoji";
import type { PingEmoji } from "@t3tools/contracts/pingAdmin";
import type { Element, ElementContent, Root } from "hast";
import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useState,
  type ComponentProps,
} from "react";
import { wordsHast } from "~/markdown/wordsHast";
import ChatMarkdown from "../../ChatMarkdown";
import { transformMarkdownUrls } from "../../chat/markdownRenderer";
import { markdownUrlTransform } from "../../chat/markdownUrlTransform";
import { TeamRelayPeopleProvider } from "../TeamRelayProfile";
import type { TeamRelayImagePreviewSource } from "../TeamRelayAttachments";

const empty: ReadonlyArray<PingEmoji> = [];
const Images = createContext<{
  catalog: ReadonlyMap<string, PingEmoji>;
  source?: TeamRelayImagePreviewSource;
}>({ catalog: new Map() });
export function PingEmojiProvider({
  source,
  ...props
}: ComponentProps<typeof TeamRelayPeopleProvider> & { source: TeamRelayImagePreviewSource }) {
  const catalog = new Map((props.overview.emoji ?? empty).map((item) => [item.name, item]));
  return (
    <Images value={{ catalog, source }}>
      <TeamRelayPeopleProvider {...props} />
    </Images>
  );
}
export const usePingEmoji = () => Array.from(useContext(Images).catalog.values());

/** Only use verified Blossom bytes. Ignore URLs embedded in someone else's message. */
function useImages(text: string) {
  const { catalog, source } = useContext(Images);
  const items = pingEmojiIn(text, catalog);
  const [urls, setUrls] = useState<ReadonlyMap<string, string>>(new Map());
  const byHash = new Map(items.map((item) => [item.sha256, item]));
  const key = [...byHash.keys()].join(",");
  const load = useEffectEvent((hashes: string) => {
    if (!source || !hashes) return;
    let live = true;
    const created = new Map<string, string>();
    void Promise.all(
      hashes.split(",").map(async (hash) => {
        const item = byHash.get(hash);
        if (!item) return;
        const preview = await source.load({ ...item, size: 1 });
        if (live && preview) created.set(item.sha256, URL.createObjectURL(preview.blob));
      }),
    ).then(() => {
      if (live) setUrls(created);
    });
    return () => {
      live = false;
      for (const url of created.values()) URL.revokeObjectURL(url);
    };
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release this row's blob URLs when its images change or it leaves the viewport.
  useEffect(() => load(key), [key]);
  return new Map(
    items.flatMap((item) => {
      const url = urls.get(item.sha256);
      return url ? [[":" + item.name + ":", url] as const] : [];
    }),
  );
}

export function PingEmojiGlyph({ text }: { text: string }) {
  return text.startsWith(":") ? <CustomGlyph text={text} /> : text;
}

function CustomGlyph({ text }: { text: string }) {
  const src = useImages(text).get(text);
  return src ? (
    <img alt={text} src={src} className="inline-block size-[1em] object-contain" />
  ) : (
    text
  );
}

function insertEmoji(node: Root | Element, images: ReadonlyMap<string, string>) {
  if (node.type === "element" && ["code", "pre", "svg"].includes(node.tagName)) return;
  for (let i = node.children.length - 1; i >= 0; i--) {
    const child = node.children[i]!;
    if (child.type === "element") insertEmoji(child, images);
    if (child.type !== "text" || !child.value.includes(":")) continue;
    const parts = child.value.split(/(:[a-z0-9_+-]{2,32}:)/g).map((value): ElementContent => {
      const url = images.get(value);
      return url
        ? {
            type: "element",
            tagName: "span",
            properties: {
              role: "img",
              ariaLabel: value,
              title: value,
              className:
                "inline-block size-[1.25em] align-text-bottom bg-contain bg-center bg-no-repeat".split(
                  " ",
                ),
              style: `background-image:url(${url})`,
            },
            children: [],
          }
        : { type: "text", value: expandGithubEmojiAliases(value) };
    });
    node.children.splice(i, 1, ...parts);
  }
}

export function PingMarkdown(props: ComponentProps<typeof ChatMarkdown>) {
  const { catalog } = useContext(Images);
  if (!catalog.size || !props.text.includes(":")) return <ChatMarkdown {...props} />;
  return <CustomMarkdown {...props} />;
}

function CustomMarkdown(props: ComponentProps<typeof ChatMarkdown>) {
  const images = useImages(props.text);
  if (!images.size) return <ChatMarkdown {...props} />;
  const tree = wordsHast(props.text, {
    math: false,
    breaks: true,
    escapeHtml: true,
    insights: false,
    extensions: { ...props.extensions, githubEmoji: false },
  });
  transformMarkdownUrls(tree, markdownUrlTransform, props.text);
  insertEmoji(tree, images);
  return <ChatMarkdown {...props} tree={tree} />;
}
