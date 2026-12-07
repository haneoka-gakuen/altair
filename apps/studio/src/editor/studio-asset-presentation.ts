import type { ResourceBrowserNode } from "@haneoka/altair/resource-browser";

export function studioAssetPresentation(node: ResourceBrowserNode, artwork: (source: string) => string) {
  const imageUrl = (value: unknown): string => {
    if (typeof value !== "string" || !value.trim()) return "";
    try {
      return artwork(value);
    } catch {
      return "";
    }
  };
  const base = { id: node.id, type: node.type, path: node.path, name: node.name, title: node.description || node.name };
  if (node.type === "directory") return { ...base, image: "", displayKind: "directory" };
  const projection = node.presentation;
  const preview = projection?.data.preview;
  const images = preview && typeof preview === "object" && !Array.isArray(preview) ? preview as Record<string, unknown> : {};
  const image = imageUrl(node.previewUrl);
  const primary = imageUrl(images.image);
  const runtime = imageUrl(images.runtime);
  return {
    ...base,
    image,
    displayKind: node.displayKind,
    ...(node.detail ? { detail: node.detail } : {}),
    ...(projection ? { presentation: {
      kind: projection.kind,
      data: {
        ...projection.data,
        faceImage: imageUrl(projection.data.faceImage),
        thumbnailImage: imageUrl(projection.data.thumbnailImage),
        ...(projection.kind === "live2d" ? { bandImage: imageUrl(projection.data.bandImage) } : {}),
        preview: {
          ...images,
          image: primary || (projection.kind === "live2d" && !runtime ? image : ""),
          runtime,
          url: imageUrl(images.url) || (projection.kind === "spine" ? image : ""),
        },
      },
    } } : {}),
  };
}
