import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentType } from "react";
import type { AltairAuthoredNode, JsonObject } from "@haneoka/altair/documents";
import { importWebGal, webGalCommandToAuthoredNode } from "@haneoka/altair-plugin-webgal";
import {
  Boxes,
  Camera,
  Clock,
  Code2,
  Film,
  Image,
  Layers,
  LayoutList,
  Library,
  Music,
  PersonStanding,
  Plus,
  Search,
  Settings2,
  Sparkles,
  Star,
  Type,
  UserRound,
  Workflow,
  X,
  type MaterialIconComponent,
} from "@haneoka/altair-ui-react";
import { nativeCommands } from "../native-project";
import { COMMAND_LIBRARY_PATH, sessionCommandLibrary, insertLibraryCommand } from "../command-library";
import { EDITOR_COMMANDS } from "../commands";
import type { EditorSession } from "../session";
import type { TimelineInsertApi } from "./DockPanel";
import { tr, useStudioI18n } from "../i18n";

type Category =
  | "all"
  | "favorites"
  | "dialogue"
  | "character"
  | "motion"
  | "stage"
  | "camera"
  | "effects"
  | "audio"
  | "transition"
  | "chat"
  | "timing"
  | "flow"
  | "media"
  | "system"
  | "groups"
  | "webgal";

const CATEGORY: Record<Category, { label: string; icon: MaterialIconComponent | ComponentType }> = {
  all: { label: "All", icon: Layers },
  favorites: { label: "Favorites", icon: Star },
  dialogue: { label: "Dialogue", icon: Type },
  character: { label: "Characters", icon: UserRound },
  motion: { label: "Motion / Expression", icon: PersonStanding },
  stage: { label: "Stage", icon: Image },
  camera: { label: "Camera", icon: Camera },
  effects: { label: "Effects", icon: Sparkles },
  audio: { label: "Audio", icon: Music },
  transition: { label: "Transitions", icon: Film },
  chat: { label: "Phone", icon: LayoutList },
  timing: { label: "Timing", icon: Clock },
  flow: { label: "Flow", icon: Workflow },
  media: { label: "Media", icon: Library },
  system: { label: "System", icon: Settings2 },
  groups: { label: "Command groups", icon: Boxes },
  webgal: { label: "WebGAL", icon: Code2 },
};
const ORDER = Object.keys(CATEGORY) as Category[];

/** Commands the old timeline tray filed under a different heading than their descriptor. */
const REFILE: Readonly<Record<string, Category>> = {
  Motion: "motion",
  Expression: "motion",
  Look: "motion",
  LookTarget: "motion",
  MotionLoop: "motion",
  EyeBlink: "motion",
  Effect: "effects",
  PostEffect: "effects",
  Flash: "effects",
  Shake: "effects",
  Brightness: "effects",
  Alpha: "effects",
  RimLight: "effects",
};

interface Entry {
  id: string;
  label: string;
  category: Category;
  /** Inserted through the open timeline at its playhead. */
  timelineKind?: string;
  /** Only meaningful on a timeline. */
  timelineOnly?: boolean;
  initial?(): AltairAuthoredNode;
  favorite?: boolean;
  run?(): void;
}

export function CommandBrowser({
  session,
  inserter,
  resolveLine,
  onInserted,
  focusRequest,
  notify,
}: {
  session: EditorSession;
  /** Present while a timeline of the shown scene is open; clips then land at its playhead. */
  inserter: TimelineInsertApi | null;
  /** Activates the shown scene when needed and returns the source line to insert after. */
  resolveLine(): Promise<number>;
  onInserted(): void;
  focusRequest?: number;
  notify(message: string): void;
}) {
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const { i18n } = useStudioI18n();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<Category>("all");
  const search = useRef<HTMLInputElement>(null);
  const callbacks = useRef({ resolveLine, onInserted, notify });
  callbacks.current = { resolveLine, onInserted, notify };
  useEffect(() => {
    if (focusRequest) search.current?.focus();
  }, [focusRequest]);
  const libraryText = session.document(COMMAND_LIBRARY_PATH)?.text;
  const library = useMemo(() => sessionCommandLibrary(session), [session, libraryText]);
  const locale = state.project?.meta.locale ?? "ja";
  const entrySceneId = state.project?.entrySceneId ?? "";

  const entries = useMemo((): Entry[] => {
    const favoriteIds = new Set(
      library.favorites.map(
        (type) =>
          `${type.plugin === "haneoka.altair-adv" ? "adv" : type.plugin === "haneoka.altair" ? "core" : "webgal"}:${type.name.replace(/^effect\./u, "")}`,
      ),
    );
    const core = (name: string, label: string, args: JsonObject = {}): Entry => ({
      id: `core:${name}`,
      label: tr(label),
      category: "flow",
      initial: () => ({ id: crypto.randomUUID(), type: { plugin: "haneoka.altair", name }, schemaVersion: 1, arguments: args }),
    });
    const clip = (kind: string, label: string, category: Category): Entry => ({
      id: `clip:${kind}`,
      label: tr(label),
      category,
      timelineKind: kind,
      timelineOnly: true,
    });
    const list: Entry[] = [
      ...nativeCommands.map((command) => ({
        id: `adv:${command.name}`,
        label: command.label,
        category: REFILE[command.name] ?? ((command.category in CATEGORY ? command.category : "system") as Category),
        timelineKind: command.name,
        initial: command.initial,
      })),
      clip("storyTitle", "Story title", "stage"),
      clip("mediaClip", "Media clip", "stage"),
      clip("propertyClip", "Camera keyframes", "camera"),
      clip("adjustment", "Adjustment layer", "effects"),
      clip("mask", "Layer mask", "effects"),
      clip("audioClip", "Audio clip", "audio"),
      ...(inserter?.references ? [clip("timelineRef", "Timeline reference", "flow")] : []),
      { ...core("dialogue", "Dialogue visibility", { enabled: true }), timelineKind: "dialogue", category: "dialogue" },
      core("jump", "Jump to scene", { target: { sceneId: entrySceneId } }),
      core("call", "Call scene", { target: { sceneId: entrySceneId } }),
      core("return", "Return"),
      core("end", "End story"),
      core("setVariable", "Set variable", { name: "value", value: 0 }),
      ...EDITOR_COMMANDS.filter((command) => command.name !== "comment").map(
        (command): Entry => ({
          id: `webgal:${command.name}`,
          label: command.name,
          category: "webgal",
          initial: () => {
            const imported = importWebGal(command.initial, {
              localeIndex: Math.max(0, ["ja", "en", "zh-TW", "zh-CN", "ko"].indexOf(locale)),
            });
            const value = imported.project.scenes[0]?.commands[0];
            if (!value) throw new Error(tr("Missing statement"));
            return webGalCommandToAuthoredNode(value);
          },
        }),
      ),
    ];
    for (const entry of list) entry.favorite = favoriteIds.has(entry.id);
    for (const group of library.groups)
      list.push({
        id: `group:${group.id}`,
        label: group.name,
        category: "groups",
        favorite: library.favoriteGroups?.includes(group.id) ?? false,
        run: () =>
          void callbacks.current
            .resolveLine()
            .then((line) => session.insertGroup(group, line))
            .then(() => callbacks.current.onInserted(), fail),
      });
    return list;
  }, [i18n.language, library, locale, entrySceneId, inserter?.references, session]);

  function fail(error: unknown) {
    callbacks.current.notify(tr(error instanceof Error ? error.message : String(error)));
  }

  const present = useMemo(() => {
    const used = new Set(entries.map((entry) => entry.category));
    return ORDER.filter(
      (value) => value === "all" || used.has(value) || (value === "favorites" && entries.some((entry) => entry.favorite)),
    );
  }, [entries]);
  const shownCategory = present.includes(category) ? category : "all";
  const needle = query.trim().toLocaleLowerCase();
  const visible = entries.filter(
    (entry) =>
      (needle
        ? `${entry.label} ${entry.id}`.toLocaleLowerCase().includes(needle)
        : shownCategory === "all" ||
          entry.category === shownCategory ||
          (shownCategory === "favorites" && entry.favorite)),
  );

  const run = (entry: Entry) => {
    try {
      if (entry.run) return entry.run();
      if (inserter && entry.timelineKind) {
        inserter.insert(entry.timelineKind);
        return;
      }
      if (!entry.initial) return;
      const node = entry.initial();
      void resolveLine()
        .then((line) => {
          insertLibraryCommand(session, node, line);
          onInserted();
        })
        .catch(fail);
    } catch (error) {
      fail(error);
    }
  };

  const placement = tr(inserter ? "Adds at the playhead" : "Adds after the current line");
  return (
    <div className="author-add-library" role="region" aria-label={tr("Add library")}>
      <div className="author-add-search">
        <label className="author-field-search">
          <Search aria-hidden />
          <input
            ref={search}
            type="search"
            value={query}
            placeholder={tr("authoring.searchCommands")}
            aria-label={tr("authoring.searchCommands")}
            onChange={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && query) {
                event.stopPropagation();
                setQuery("");
              } else if (event.key === "Enter" && visible[0]) {
                event.preventDefault();
                run(visible[0]);
              }
            }}
          />
          {query && (
            <button type="button" className="author-icon-button" aria-label={tr("Clear search")} title={tr("Clear search")} onClick={() => setQuery("")}>
              <X aria-hidden />
            </button>
          )}
        </label>
      </div>
      <div className="author-add-body">
        <div className="author-add-categories" role="tablist" aria-orientation="vertical" aria-label={tr("Command categories")}>
          {present.map((value) => {
            const Icon = CATEGORY[value].icon;
            const label = tr(CATEGORY[value].label);
            return (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={!needle && shownCategory === value}
                title={label}
                onClick={() => {
                  setQuery("");
                  setCategory(value);
                }}
              >
                <Icon aria-hidden />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
        <div className="author-add-items" role="tabpanel" aria-label={needle ? tr("Search results") : tr(CATEGORY[shownCategory].label)}>
          {visible.length === 0 ? (
            <p className="author-add-empty">{tr("authoring.noOptions")}</p>
          ) : (
            visible.map((entry) => {
              const Icon = CATEGORY[entry.category].icon;
              const blocked = entry.timelineOnly && !inserter;
              return (
                <button
                  key={entry.id}
                  type="button"
                  className="author-add-item"
                  disabled={blocked}
                  title={blocked ? tr("Open a timeline to add clips") : `${entry.label}\n${placement}`}
                  onClick={() => run(entry)}
                >
                  <Icon aria-hidden />
                  <span>{entry.label}</span>
                  {entry.favorite && <Star className="author-add-favorite" aria-label={tr("Favorites")} />}
                  <Plus className="author-add-plus" aria-hidden />
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
