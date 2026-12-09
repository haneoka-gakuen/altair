import { useMemo, useRef, useState, type DragEvent } from "react";
import { MEDIA_DRAG_TYPE } from "../timeline/TimelineTracks";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  ArrowUp,
  Download,
  Folder,
  Image,
  LayoutList,
  MoreVertical,
  Music,
  Plus,
  Search,
  Sparkles,
  Upload,
  UserRound,
  Video,
  X,
} from "@haneoka/altair-ui-react";
import { tr, useStudioI18n } from "../i18n";
import type { EditorSession } from "../session";
import {
  formatMediaSize,
  type MediaInsertOverride,
  type ProjectMediaCategory,
  type ProjectMediaFilter,
  type ProjectMediaItem,
} from "./project-media";

/** Media cards drag onto timeline tracks; the timeline resolves the id against the same project media list. */
function dragMedia(event: DragEvent<HTMLElement>, item: ProjectMediaItem) {
  event.dataTransfer.setData(MEDIA_DRAG_TYPE, item.id);
  event.dataTransfer.setData("text/plain", item.label);
  event.dataTransfer.effectAllowed = "copy";
}

const CATEGORIES: ReadonlyArray<{ id: ProjectMediaFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "background", label: "Background" },
  { id: "character", label: "Characters" },
  { id: "image", label: "Images" },
  { id: "video", label: "Video" },
  { id: "audio", label: "Audio" },
  { id: "effect", label: "Effects" },
];

function MediaCategoryIcon({ category }: { category: ProjectMediaCategory }) {
  switch (category) {
    case "character":
      return <UserRound aria-hidden />;
    case "video":
      return <Video aria-hidden />;
    case "audio":
      return <Music aria-hidden />;
    case "effect":
      return <Sparkles aria-hidden />;
    case "background":
    case "image":
      return <Image aria-hidden />;
  }
}

const folderOf = (item: ProjectMediaItem) => (item.path?.includes("/") ? item.path.slice(0, item.path.lastIndexOf("/")) : "");

export function ProjectMediaDock({
  items,
  selectedId,
  usedAssets,
  importing = false,
  onSelect,
  onInsert,
  onImportFiles,
  onServerAssets,
  onImportAssetPack,
  onOpenFiles,
}: {
  items: readonly ProjectMediaItem[];
  selectedId: string | null;
  usedAssets: ReadonlySet<string>;
  importing?: boolean;
  onSelect(item: ProjectMediaItem): void;
  onInsert(item: ProjectMediaItem): void;
  onImportFiles(files: FileList): void;
  onServerAssets(): void;
  onImportAssetPack(): void;
  onOpenFiles(): void;
}) {
  const { i18n } = useStudioI18n();
  const [category, setCategory] = useState<ProjectMediaFilter>("all");
  const [query, setQuery] = useState("");
  const [folder, setFolder] = useState("");
  const [view, setView] = useState<"grid" | "list">("grid");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const counts = useMemo(() => {
    const map = new Map<ProjectMediaFilter, number>();
    map.set("all", items.length);
    for (const item of items) map.set(item.category, (map.get(item.category) ?? 0) + 1);
    return map;
  }, [items]);

  const needle = query.trim().toLocaleLowerCase();
  // Folders only organise the unfiltered library; a search or a category shows every match flat.
  const browsing = !needle && category === "all";
  const folders = useMemo(() => {
    if (!browsing) return [];
    const prefix = folder ? `${folder}/` : "";
    const found = new Map<string, number>();
    for (const item of items) {
      const dir = folderOf(item);
      if (!dir.startsWith(prefix) || dir === folder) continue;
      const name = dir.slice(prefix.length).split("/")[0]!;
      found.set(name, (found.get(name) ?? 0) + 1);
    }
    return [...found].sort(([a], [b]) => a.localeCompare(b, i18n.language));
  }, [items, folder, browsing, i18n.language]);

  const visible = useMemo(
    () =>
      items.filter((item) => {
        if (browsing) return !folder || folderOf(item).startsWith(folder + "/") || folderOf(item) === folder;
        if (category !== "all" && item.category !== category) return false;
        return (
          !needle ||
          `${item.label} ${item.subtitle} ${item.path ?? ""} ${item.resourceRef ?? ""}`.toLocaleLowerCase().includes(needle)
        );
      }),
    [items, category, needle, folder, browsing],
  );

  const visualItems =
    view === "grid" ? visible.filter((item) => item.category !== "audio" && item.category !== "effect") : [];
  const rowItems =
    view === "grid" ? visible.filter((item) => item.category === "audio" || item.category === "effect") : visible;
  const hasRealMedia = items.some((item) => !item.builtin);

  const isInSelection = (item: ProjectMediaItem) =>
    Boolean((item.path && usedAssets.has(item.path)) || (item.resourceRef && usedAssets.has(item.resourceRef)));
  const crumbs = folder ? folder.split("/") : [];

  return (
    <div className="author-media-dock">
      <input
        ref={fileInputRef}
        hidden
        type="file"
        multiple
        accept="image/*,video/*,audio/*"
        aria-label={tr("Import files")}
        onChange={(event) => {
          const files = event.currentTarget.files;
          if (files?.length) onImportFiles(files);
          event.currentTarget.value = "";
        }}
      />

      <div className="author-media-categories" role="tablist" aria-label={tr("Media categories")}>
        {CATEGORIES.map((entry) => {
          const count = counts.get(entry.id) ?? 0;
          return (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={category === entry.id}
              className="author-media-chip"
              title={`${tr(entry.label)} (${count})`}
              onClick={() => setCategory(entry.id)}
            >
              {tr(entry.label)}
            </button>
          );
        })}
      </div>

      <div className="author-media-toolbar">
        <label className="author-field-search">
          <Search aria-hidden />
          <input
            type="search"
            value={query}
            aria-label={tr("Search assets")}
            placeholder={tr("Search assets")}
            onChange={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && query) {
                event.stopPropagation();
                setQuery("");
              }
            }}
          />
          {query && (
            <button
              type="button"
              className="author-icon-button"
              aria-label={tr("Clear search")}
              title={tr("Clear search")}
              onClick={() => setQuery("")}
            >
              <X aria-hidden />
            </button>
          )}
        </label>
        <button
          type="button"
          className="author-icon-button"
          disabled={importing}
          aria-label={tr("Import files")}
          title={tr("Import files")}
          onClick={() => fileInputRef.current?.click()}
        >
          <Upload aria-hidden />
        </button>
        <button
          type="button"
          className="author-icon-button"
          aria-pressed={view === "list"}
          aria-label={tr("List view")}
          title={tr("List view")}
          onClick={() => setView((current) => (current === "grid" ? "list" : "grid"))}
        >
          <LayoutList aria-hidden />
        </button>
        <DropdownMenu.Root dir={i18n.dir()}>
          <DropdownMenu.Trigger asChild>
            <button
              type="button"
              className="author-icon-button"
              aria-label={tr("Media actions")}
              title={tr("Media actions")}
            >
              <MoreVertical aria-hidden />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content className="editor-file-menu" align="end" sideOffset={4}>
              <DropdownMenu.Item disabled={importing} onSelect={onServerAssets}>
                <span>{tr("Import from server")}</span>
                <Download aria-hidden size={16} />
              </DropdownMenu.Item>
              <DropdownMenu.Item disabled={importing} onSelect={onImportAssetPack}>
                {tr("Import asset pack")}
              </DropdownMenu.Item>
              <DropdownMenu.Separator />
              <DropdownMenu.Item onSelect={onOpenFiles}>{tr("Project files")}</DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>

      {browsing && crumbs.length > 0 && (
        <nav className="author-media-crumbs" aria-label={tr("Folders")}>
          <button type="button" onClick={() => setFolder(crumbs.slice(0, -1).join("/"))} aria-label={tr("Parent folder")} title={tr("Parent folder")}>
            <ArrowUp aria-hidden />
          </button>
          <button type="button" onClick={() => setFolder("")}>
            {tr("Project media")}
          </button>
          {crumbs.map((name, index) => (
            <button
              key={crumbs.slice(0, index + 1).join("/")}
              type="button"
              aria-current={index === crumbs.length - 1 ? "location" : undefined}
              onClick={() => setFolder(crumbs.slice(0, index + 1).join("/"))}
            >
              {name}
            </button>
          ))}
        </nav>
      )}

      <div className="author-media-content" data-view={view}>
        {visible.length === 0 && folders.length === 0 ? (
          <div className="author-media-empty">
            <p>{tr(hasRealMedia || needle ? "authoring.noOptions" : "No project media yet")}</p>
            {!hasRealMedia && !needle && (
              <button type="button" className="author-button author-button--tonal" disabled={importing} onClick={() => fileInputRef.current?.click()}>
                <Upload aria-hidden />
                {tr("Import files")}
              </button>
            )}
          </div>
        ) : (
          <>
            {folders.length > 0 && (
              <div className="author-media-folders" role="list" aria-label={tr("Folders")}>
                {folders.map(([name, count]) => (
                  <div key={name} role="listitem">
                    <button
                      type="button"
                      className="author-media-folder"
                      onClick={() => setFolder(folder ? `${folder}/${name}` : name)}
                    >
                      <Folder aria-hidden />
                      <span className="author-media-label">{name}</span>
                      <span className="author-media-count">{count}</span>
                    </button>
                  </div>
                ))}
              </div>
            )}

            {visualItems.length > 0 && (
              <div className="author-media-grid" role="list" aria-label={tr("Project media")}>
                {visualItems.map((item) => {
                  const selected = selectedId === item.id;
                  const used = isInSelection(item);
                  return (
                    <div
                      key={item.id}
                      role="listitem"
                      className="author-media-card"
                      data-selected={selected || undefined}
                      data-in-selection={used || undefined}
                    >
                      <button
                        type="button"
                        className="author-media-card-main"
                        aria-pressed={selected}
                        title={`${item.label}\n${item.subtitle}`}
                        draggable
                        onDragStart={(event) => dragMedia(event, item)}
                        onClick={() => onSelect(item)}
                        onDoubleClick={() => onInsert(item)}
                      >
                        <span className="author-media-thumb">
                          {item.thumbUrl ? (
                            <img src={item.thumbUrl} alt="" loading="lazy" draggable={false} />
                          ) : (
                            <MediaCategoryIcon category={item.category} />
                          )}
                          {used && <span className="author-media-used-dot" title={tr("Used in selection")} />}
                        </span>
                        <span className="author-media-label">{item.label}</span>
                      </button>
                      <button
                        type="button"
                        className="author-media-add"
                        aria-label={tr("Insert into timeline")}
                        title={tr("Insert into timeline")}
                        onClick={() => onInsert(item)}
                      >
                        <Plus aria-hidden />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            {rowItems.length > 0 && (
              <div className="author-media-list" role="list" aria-label={tr("Media")}>
                {rowItems.map((item) => {
                  const selected = selectedId === item.id;
                  const used = isInSelection(item);
                  return (
                    <div
                      key={item.id}
                      role="listitem"
                      className="author-media-row"
                      data-selected={selected || undefined}
                      data-in-selection={used || undefined}
                    >
                      <button
                        type="button"
                        className="author-media-row-main"
                        aria-pressed={selected}
                        title={item.subtitle}
                        draggable
                        onDragStart={(event) => dragMedia(event, item)}
                        onClick={() => onSelect(item)}
                        onDoubleClick={() => onInsert(item)}
                      >
                        <span className="author-media-row-icon">
                          {item.thumbUrl ? (
                            <img src={item.thumbUrl} alt="" loading="lazy" draggable={false} />
                          ) : (
                            <MediaCategoryIcon category={item.category} />
                          )}
                        </span>
                        <span className="author-media-card-meta">
                          <span className="author-media-label">{item.label}</span>
                          <span className="author-media-sub">{item.subtitle}</span>
                        </span>
                        {used && <span className="author-media-used-dot" title={tr("Used in selection")} />}
                      </button>
                      <button
                        type="button"
                        className="author-media-add"
                        aria-label={tr("Insert into timeline")}
                        title={tr("Insert into timeline")}
                        onClick={() => onInsert(item)}
                      >
                        <Plus aria-hidden />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export function ProjectMediaInspector({
  session,
  item,
  onInsert,
  onRevealFile,
}: {
  session: EditorSession;
  item: ProjectMediaItem;
  onInsert(item: ProjectMediaItem, override?: MediaInsertOverride): void;
  onRevealFile?(path: string): void;
}) {
  const fileUrl = item.path ? session.url(item.path) : undefined;
  const canImageVariants = item.mediaKind === "image" && Boolean(item.path || item.resourceRef);
  const canAudioVariants = item.category === "audio";

  return (
    <div className="author-asset-inspector">
      <div className="author-asset-preview">
        {item.thumbUrl ? (
          <img src={item.thumbUrl} alt={item.label} />
        ) : item.mediaKind === "video" && fileUrl ? (
          <video src={fileUrl} controls preload="metadata" />
        ) : item.mediaKind === "audio" && fileUrl ? (
          <audio src={fileUrl} controls preload="metadata" />
        ) : (
          <MediaCategoryIcon category={item.category} />
        )}
      </div>

      <div className="author-asset-actions">
        <button
          type="button"
          className="author-button author-button--filled"
          onClick={() => onInsert(item)}
        >
          <Plus aria-hidden />
          {tr("Insert into timeline")}
        </button>

        {canImageVariants && item.category !== "background" && (
          <button
            type="button"
            className="author-button author-button--tonal"
            onClick={() => onInsert(item, "background")}
          >
            <Image aria-hidden />
            {tr("Insert as background")}
          </button>
        )}

        {canImageVariants && item.category === "background" && (
          <button
            type="button"
            className="author-button author-button--tonal"
            onClick={() => onInsert(item, "imageClip")}
          >
            <Image aria-hidden />
            {tr("Insert as image clip")}
          </button>
        )}

        {canAudioVariants && (
          <>
            <button
              type="button"
              className="author-button author-button--tonal"
              onClick={() => onInsert(item, "bgm")}
            >
              <Music aria-hidden />
              {tr("Insert as BGM")}
            </button>
            <button
              type="button"
              className="author-button author-button--tonal"
              onClick={() => onInsert(item, "se")}
            >
              <Music aria-hidden />
              {tr("Insert as sound effect")}
            </button>
          </>
        )}

        {item.path && onRevealFile && (
          <button
            type="button"
            className="author-button author-button--tonal"
            onClick={() => onRevealFile(item.path!)}
          >
            <Folder aria-hidden />
            {tr("Reveal in files")}
          </button>
        )}
      </div>

      <dl className="author-asset-meta">
        {item.path ? (
          <div>
            <dt>{tr("File path")}</dt>
            <dd>{item.path}</dd>
          </div>
        ) : item.resourceRef ? (
          <div>
            <dt>{tr("Source ID")}</dt>
            <dd>{item.resourceRef}</dd>
          </div>
        ) : null}
        {item.file && (
          <>
            <div>
              <dt>{tr("Media type")}</dt>
              <dd>{item.file.blob.type || tr("Unknown")}</dd>
            </div>
            <div>
              <dt>{tr("File size")}</dt>
              <dd>{formatMediaSize(item.file.blob.size)}</dd>
            </div>
          </>
        )}
      </dl>
    </div>
  );
}
