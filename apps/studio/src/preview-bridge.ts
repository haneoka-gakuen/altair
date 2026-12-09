import type { VegaPreviewRouteDecision } from "@haneoka/vega-protocol";
import {
  AltairPreviewClient,
  bootstrapAltairPreview,
  type VegaJsonValue,
  type VegaPreviewBreakpoint,
  type VegaPreviewEvent,
  type VegaPreviewIdentity,
  type VegaPreviewTransform,
} from "@haneoka/altair-preview-client";
import type { AltairPreviewSession, JsonObject } from "@haneoka/altair";

export interface AltairStudioEmbeddedPreviewConfig {
  /**
   * URL of a Vega-owned runtime document. Altair never imports the renderer
   * into its React tree; communication is exclusively over the preview port.
   */
  readonly runtimeUrl: string;
  readonly targetOrigin: string;
  /** One-use capability issued by the trusted local preview broker. */
  readonly token: string;
  readonly identity: VegaPreviewIdentity;
}
export interface StudioAudioStatus {
  device: string;
  channels: {
    name: string;
    category: string;
    backend: string;
    state: string;
    playing: boolean;
    position: number;
    volume: number;
    captured: boolean;
  }[];
}

declare global {
  interface Window {
    /**
     * Desktop/local-daemon shells may inject this before Studio starts.
     * Browser builds deliberately ship without a preview token.
     */
    __ALTAIR_VEGA_PREVIEW__?: AltairStudioEmbeddedPreviewConfig;
  }
}

export const resolveStudioPreviewConfig = (
  config: AltairStudioEmbeddedPreviewConfig | undefined,
  studioUrl: string,
): AltairStudioEmbeddedPreviewConfig | undefined => {
  if (!config) return undefined;
  const studio = new URL(studioUrl);
  const runtimeUrl = new URL(config.runtimeUrl, studio);
  if (runtimeUrl.origin === studio.origin) {
    throw new Error("Vega preview runtime must use a dedicated origin");
  }
  if (runtimeUrl.origin !== config.targetOrigin) {
    throw new Error("Configured Vega runtime URL does not match its exact targetOrigin");
  }
  if (config.token.length < 24) throw new Error("Configured Vega preview token is too short");
  return { ...config, runtimeUrl: runtimeUrl.href };
};

export const studioPreviewConfig = (): AltairStudioEmbeddedPreviewConfig | undefined =>
  resolveStudioPreviewConfig(window.__ALTAIR_VEGA_PREVIEW__, window.location.href);

export class StudioPreviewBridge {
  private client: AltairPreviewClient | undefined;
  private session: AltairPreviewSession | undefined;
  private breakpointConfiguration: readonly VegaPreviewBreakpoint[] | undefined;
  private connectionIdentity: VegaPreviewIdentity | undefined;

  async connect(target: Window, config: AltairStudioEmbeddedPreviewConfig): Promise<void> {
    this.close();
    const client = bootstrapAltairPreview(target, config.targetOrigin, config.identity, config.token, {
      timeoutMs: 8_000,
    });
    await this.adoptClient(client);
    this.connectionIdentity = { ...config.identity };
  }

  /**
   * Attach a brokered MessagePort directly. Studio uses this for its bundled
   * Vega runtime while desktop shells can retain the authenticated iframe path.
   */
  async connectPort(port: MessagePort, identity: VegaPreviewIdentity): Promise<void> {
    this.close();
    const client = new AltairPreviewClient({
      identity,
      port,
      timeoutMs: 8_000,
    });
    await this.adoptClient(client);
    this.connectionIdentity = { ...identity };
  }

  /** Adopt a preview provider session contributed through Altair API 2. */
  connectSession(
    session: AltairPreviewSession,
    initialBreakpoints?: readonly VegaPreviewBreakpoint[],
    identity?: VegaPreviewIdentity,
  ): void {
    if (!session || typeof session.request !== "function") {
      throw new TypeError("Altair preview session is invalid");
    }
    this.close();
    this.session = session;
    this.breakpointConfiguration = initialBreakpoints ? structuredClone(initialBreakpoints) : undefined;
    this.connectionIdentity = identity ? { ...identity } : undefined;
  }

  private async adoptClient(client: AltairPreviewClient): Promise<void> {
    this.client = client;
    try {
      await client.waitUntilReady({ timeoutMs: 8_000 });
    } catch (error) {
      client.close();
      if (this.client === client) this.client = undefined;
      throw error;
    }
  }

  get connected(): boolean {
    return Boolean(this.session || (this.client?.capabilities && !this.client.isClosed));
  }

  onEvent(listener: (event: VegaPreviewEvent) => void): () => void {
    if (this.session) {
      return this.session.onEvent?.((event) => listener(event as unknown as VegaPreviewEvent)) ?? (() => undefined);
    }
    return this.requireClient().onEvent(listener);
  }

  async load(story: VegaJsonValue, commandIndex: number, signal?: AbortSignal): Promise<void> {
    const response = await this.request({ name: "runtime.load", story, commandIndex }, signal);
    if (response.status === "superseded") throw new Error("Preview load was superseded by a newer revision");
  }

  async answerRoute(commandIndex: number, visit: number, value: number | string): Promise<void> {
    const response = await this.request({ name: "runtime.route-answer", commandIndex, visit, value });
    if (response.status !== "executed") throw new Error(response.error?.message ?? "The saved choice is unavailable");
  }

  async loadExportRoute(story: VegaJsonValue, choiceRoute: readonly VegaPreviewRouteDecision[], interactiveRoute = false): Promise<void> {
    const response = await this.request({ name: "runtime.load", story, commandIndex: 0, choiceRoute, interactiveRoute });
    if (response.status !== "executed")
      throw new Error(response.error?.message ?? "Preview load was superseded by a newer revision");
  }

  async syncScene(
    sceneId: string,
    sceneRevision: string,
    story: VegaJsonValue,
    commandIndex: number,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const response = await this.request(
      {
        name: "editor.sync-scene",
        sceneId,
        sceneRevision,
        story,
        commandIndex,
      },
      signal,
    );
    return response.status === "executed";
  }

  async seek(commandIndex: number, signal?: AbortSignal): Promise<void> {
    const response = await this.request({ name: "runtime.seek", commandIndex }, signal);
    if (response.status === "superseded") return;
  }

  async snapshot(signal?: AbortSignal): Promise<VegaJsonValue | undefined> {
    const response = await this.request({ name: "runtime.snapshot" }, signal);
    return response.status === "executed" ? response.result : undefined;
  }

  async play(signal?: AbortSignal): Promise<void> {
    await this.request({ name: "runtime.play" }, signal);
  }

  async pause(signal?: AbortSignal): Promise<void> {
    await this.request({ name: "runtime.pause" }, signal);
  }

  async runScene(commandIndex = 0, signal?: AbortSignal): Promise<void> {
    await this.request({ name: "editor.run-scene", commandIndex }, signal);
  }

  async runFrom(commandIndex: number, signal?: AbortSignal): Promise<void> {
    await this.request({ name: "editor.run-from", commandIndex }, signal);
  }

  /** Audition owners must distinguish executed requests from superseded ones. */
  async auditionCommand(
    command: Parameters<AltairPreviewClient["request"]>[0],
    signal?: AbortSignal,
  ): Promise<VegaJsonValue | undefined> {
    const response = await this.request(command, signal);
    if (response.status !== "executed") throw new Error("Animation audition was superseded");
    return response.result;
  }

  async auditionCommandReceipt(
    command: Parameters<AltairPreviewClient["request"]>[0],
    signal?: AbortSignal,
  ): Promise<{
    readonly result: VegaJsonValue | undefined;
    readonly revision: number;
    readonly identity: VegaPreviewIdentity;
  }> {
    const identity = this.connectionIdentity;
    if (!identity) throw new Error("Animation audition was superseded");
    const response = await this.request(command, signal);
    if (response.status !== "executed") throw new Error("Animation audition was superseded");
    if (this.connectionIdentity !== identity || !Number.isSafeInteger(response.revision) || response.revision < 0)
      throw new Error("Animation audition was superseded");
    return { result: response.result, revision: response.revision, identity: { ...identity } };
  }

  async runSnippet(commands: readonly VegaJsonValue[], label?: string, signal?: AbortSignal): Promise<void> {
    await this.request({ name: "editor.run-snippet", commands, ...(label ? { label } : {}) }, signal);
  }

  async continue(signal?: AbortSignal): Promise<void> {
    await this.request({ name: "debug.continue" }, signal);
  }

  async step(signal?: AbortSignal): Promise<void> {
    await this.request({ name: "debug.step" }, signal);
  }

  async setBreakpoints(breakpoints: readonly VegaPreviewBreakpoint[], signal?: AbortSignal): Promise<void> {
    const response = await this.request({ name: "debug.breakpoints.set", breakpoints }, signal);
    if (response.status !== "executed") throw new Error("Preview breakpoint update was superseded");
    this.breakpointConfiguration = structuredClone(breakpoints);
  }

  get configuredBreakpoints(): readonly VegaPreviewBreakpoint[] | undefined {
    return this.breakpointConfiguration ? structuredClone(this.breakpointConfiguration) : undefined;
  }

  async setVariable(variable: string, value: VegaJsonValue, signal?: AbortSignal): Promise<void> {
    const response = await this.request({ name: "debug.variables.set", variable, value }, signal);
    if (response.status !== "executed") throw new Error("Variable update was superseded");
  }
  async variables(signal?: AbortSignal): Promise<VegaJsonValue | undefined> {
    const response = await this.request({ name: "debug.variables" }, signal);
    return response.status === "executed" ? response.result : undefined;
  }

  async captureStage(
    signal?: AbortSignal,
    options?: { height: number; format: "image/png" | "image/jpeg" | "image/webp"; burnSubtitles?: boolean },
  ): Promise<string> {
    const response = await this.request({ name: "stage.capture", ...options }, signal);
    const value = response.result as { image?: unknown } | undefined;
    if (response.status !== "executed" || typeof value?.image !== "string")
      throw new Error("Stage capture is unavailable");
    return value.image;
  }
  private sampledSource?: { story: VegaJsonValue; id: string };
  async sampleTimeline(
    commandIndex: number,
    seconds: number,
    signal?: AbortSignal,
    source?: { id: string; story: VegaJsonValue },
    monitorAudio = false,
    previewWidth = 640,
  ): Promise<void> {
    const base = { name: "stage.timeline-sample" as const, commandIndex, seconds, monitorAudio, previewWidth };
    const cached = source && this.sampledSource?.story === source.story ? this.sampledSource : undefined;
    const id = cached?.id ?? (source ? crypto.randomUUID() : undefined);
    const send = () => this.request(source && id ? { ...base, source: { id, story: source.story } } : base, signal);
    let response = cached ? await this.request({ ...base, cachedSourceId: cached.id }, signal) : await send();
    if ((response.result as { sourceMissing?: boolean } | undefined)?.sourceMissing) response = await send();
    this.sampledSource = source && id && (response.result as { cachedSourceId?: string } | undefined)?.cachedSourceId === id
      ? { story: source.story, id }
      : undefined;
    if (response.status === "superseded") throw new DOMException("Timeline sample superseded", "AbortError");
    if (response.status !== "executed") throw new Error(response.error?.message ?? "Timeline preview is unavailable");
  }

  async clearTimelineSample(): Promise<void> {
    this.sampledSource = undefined;
    await this.request({ name: "stage.timeline-clear" }).catch(() => undefined);
  }
  async audioStatus(signal?: AbortSignal): Promise<StudioAudioStatus> {
    const response = await this.request({ name: "audio.snapshot" }, signal);
    if (response.status !== "executed") throw new Error(response.error?.message ?? "Audio device unavailable");
    return response.result as unknown as StudioAudioStatus;
  }

  async startRecording(options: {
    width: number;
    height: number;
    fps: number;
    frameByFrame?: boolean;
    transparentBackground?: boolean;
    container: "webm" | "mp4" | "mov" | "gif" | "apng" | "wav";
    burnSubtitles: boolean;
  }): Promise<void> {
    const response = await this.request({
      name: "stage.recording.start",
      ...options,
      autoAdvance: true,
    });
    if (response.status !== "executed") throw new Error(response.error?.message ?? "Video recording failed");
  }

  async finishRecording(signal?: AbortSignal): Promise<{ blob: Blob; subtitles: string }> {
    try {
      const response = await this.request({ name: "stage.recording.stop" }, signal);
      if (response.status !== "executed") throw new Error(response.error?.message ?? "Video recording failed");
      const result = response.result as { size: number; mimeType: string; subtitles: string };
      const parts: Uint8Array<ArrayBuffer>[] = [];
      for (let offset = 0; offset < result.size; offset += 192 * 1024) {
        const part = await this.request({ name: "stage.recording.read", offset }, signal);
        if (part.status !== "executed") throw new Error("Video download failed");
        const binary = atob((part.result as { data: string }).data);
        parts.push(Uint8Array.from(binary, (letter) => letter.charCodeAt(0)));
      }
      return { blob: new Blob(parts, { type: result.mimeType }), subtitles: result.subtitles };
    } finally {
      if (!signal?.aborted) await this.releaseRecording();
    }
  }

  async releaseRecording(): Promise<void> {
    await this.request({ name: "stage.recording.release" }).catch(() => {});
  }

  async stageSnapshot(signal?: AbortSignal): Promise<VegaJsonValue | undefined> {
    const response = await this.request({ name: "stage.snapshot" }, signal);
    return response.status === "executed" ? response.result : undefined;
  }

  async referenceFrame(target: string, signal?: AbortSignal): Promise<VegaJsonValue | undefined> {
    const response = await this.request({ name: "stage.reference-frame", target }, signal);
    return response.status === "executed" ? response.result : undefined;
  }

  async stageTransform(target: string, signal?: AbortSignal): Promise<VegaJsonValue | undefined> {
    const response = await this.request({ name: "stage.transform.get", target }, signal);
    return response.status === "executed" ? response.result : undefined;
  }

  async setStageTransform(
    target: string,
    transform: VegaJsonValue,
    commit: boolean,
    signal?: AbortSignal,
  ): Promise<VegaJsonValue | undefined> {
    const response = await this.request(
      {
        name: "stage.transform.set",
        target,
        transform: parseStudioPreviewTransform(transform),
        phase: commit ? "commit" : "preview",
      },
      signal,
    );
    return response.status === "executed" ? response.result : undefined;
  }

  close(): void {
    this.sampledSource = undefined;
    this.connectionIdentity = undefined;
    this.breakpointConfiguration = undefined;
    this.client?.close();
    this.client = undefined;
    const session = this.session;
    this.session = undefined;
    void Promise.resolve(session?.dispose()).catch(() => undefined);
  }

  private request(
    command: Parameters<AltairPreviewClient["request"]>[0],
    signal?: AbortSignal,
  ): ReturnType<AltairPreviewClient["request"]> {
    if (this.session) {
      return this.session
        .request(command as unknown as JsonObject, signal ? { signal } : {})
        .then((response) => response as unknown as Awaited<ReturnType<AltairPreviewClient["request"]>>);
    }
    return this.requireClient().request(command, signal ? { signal } : {});
  }

  private requireClient(): AltairPreviewClient {
    if (!this.client?.capabilities || this.client.isClosed) {
      throw new Error("Vega preview runtime is not connected");
    }
    return this.client;
  }
}

const record = (value: VegaJsonValue): Record<string, VegaJsonValue> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, VegaJsonValue>) : undefined;

const finite = (value: VegaJsonValue | undefined, path: string): number => {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new TypeError(`${path} must be a finite number`);
  }
  return value;
};

const point = (
  value: VegaJsonValue | undefined,
  path: string,
): { readonly x: number; readonly y: number } | undefined => {
  if (value === undefined) return undefined;
  const parsed = record(value);
  if (!parsed) throw new TypeError(`${path} must be an object`);
  return { x: finite(parsed.x, `${path}.x`), y: finite(parsed.y, `${path}.y`) };
};

export const parseStudioPreviewTransform = (value: VegaJsonValue): VegaPreviewTransform => {
  const parsed = record(value);
  if (!parsed) throw new TypeError("Stage transform must be an object");
  const position = point(parsed.position, "transform.position");
  const scale = point(parsed.scale, "transform.scale");
  const rotationDegrees =
    parsed.rotationDegrees === undefined ? undefined : finite(parsed.rotationDegrees, "transform.rotationDegrees");
  const opacity = parsed.opacity === undefined ? undefined : finite(parsed.opacity, "transform.opacity");
  if (opacity !== undefined && (opacity < 0 || opacity > 1)) {
    throw new RangeError("transform.opacity must be between 0 and 1");
  }
  return {
    ...(position ? { position } : {}),
    ...(scale ? { scale } : {}),
    ...(rotationDegrees === undefined ? {} : { rotationDegrees }),
    ...(opacity === undefined ? {} : { opacity }),
  };
};
