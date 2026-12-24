/**
 * llama.cpp, DRIVEN FROM ONE PLACE, IN THE PROCESS THAT IS ALLOWED TO BLOCK.
 *
 * This module is the only file in the runtime that imports `node-llama-cpp`, and
 * the only place a model is loaded, a token is generated or a vector is
 * computed. It lives in the utility process (`worker.ts` is its caller), so
 * nothing here can block the window: the main process never loads the native
 * addon at all (ADR-096), which is also why a hardware reading is a worker
 * request rather than a main-process call.
 *
 * FIVE DECISIONS THAT ARE MADE HERE AND NOWHERE ELSE:
 *
 *   1. **`build: "never"`, `skipDownload: true`.** Without them node-llama-cpp
 *      will download a llama.cpp release from GitHub, or compile one, when the
 *      prebuilt binary for this machine does not load — which is a network
 *      request and a C++ toolchain in a product that promises neither. The
 *      backend is loaded from the app's own files or the load fails and says so.
 *   2. **The backend is the one that LOADS.** `getLlamaGpuTypes("supported")`
 *      answers what this machine can actually run, and that answer, not the
 *      presence of a driver, decides. CUDA is passed over even where the
 *      library supports it: the package carries no CUDA build, and Vulkan runs
 *      on the same cards. The library's own load test cannot run in the
 *      packaged worker (the patch in `patches/` says why), so there a GPU build
 *      that does not load falls back to the CPU build rather than refusing.
 *   3. **One chat model and one embedder, at most.** A second chat model cannot
 *      be useful at once and would double the memory the chooser just spent its
 *      arithmetic on. The embedder is allowed to sit BESIDE a chat model because
 *      the knowledge search needs it while an answer is being written, and it is
 *      640 MB against the smallest chat entry's 1.2 GB. `unloadAll` drops
 *      everything, including the llama instance itself.
 *   4. **Function calling when the template can, the contract's text fallback
 *      when it cannot.** `LlamaChat` (not `LlamaChatSession`) is used precisely
 *      because it does NOT execute a tool: it answers with the calls the model
 *      asked for and lets the agent loop decide. Whether the resolved wrapper
 *      can call functions at all is the library's own test
 *      (`chatWrapper.settings.functions != null`), not a guess at the template.
 *   5. **Embeddings are L2-normalised here.** The contract promises it
 *      ("vectors are L2-normalised"), and llama.cpp's own normalisation is a
 *      build/server setting this runtime does not control.
 *
 * A CALL ID IS MINTED BY MAIN. The protocol's `callId` comes from the host, so
 * the two adapters at the bottom of this file (`chat` and `embedder`, which the
 * in-process smoke test drives) use NEGATIVE ids: main's are always positive, so
 * an adapter can never collide with a turn the app is running.
 */

import type {
  ChatModel,
  CompletionRequest,
  CompletionResult,
  Embedder,
  LoadedModelInfo,
  ModelCapability,
} from "@nexus/core";
import { join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type {
  ChatWrapper,
  Llama,
  LlamaChat,
  LlamaContext,
  LlamaContextSequence,
  LlamaEmbeddingContext,
  LlamaModel,
} from "node-llama-cpp";

import { availableMacRamBytes, type HardwareReading } from "./hardware.js";
import type { CatalogueSampling } from "./catalogue.js";
import {
  chatHistoryFrom,
  createFenceFilter,
  fallbackToolsBlock,
  functionsFrom,
  stopReasonFrom,
  toolCallsFrom,
} from "./messages.js";
import type { HostFailureCode } from "./protocol.js";

/**
 * The library, loaded through a REAL dynamic `import()`.
 *
 * `node-llama-cpp` is ESM-only, and this file is bundled into the main process's
 * CommonJS output — where a static import becomes `require("node-llama-cpp")`.
 * That happens to work on a Node with `require(esm)` and fails on one without,
 * and which Node an Electron release carries is not a fact this file can assume.
 * Holding the specifier in a variable keeps the bundler from rewriting the
 * expression, so what ships is a native dynamic import, which every Node this
 * app supports has.
 */
let library: Promise<typeof import("node-llama-cpp")> | null = null;

function llamaCpp(): Promise<typeof import("node-llama-cpp")> {
  library ??= import(librarySpecifier()) as Promise<typeof import("node-llama-cpp")>;
  return library;
}

/**
 * Where the library is, as something `import()` can take.
 *
 * In development and under Vitest that is the bare specifier — `out/main` and the
 * test's own module both sit inside `apps/desktop`, so Node resolves
 * `node_modules/node-llama-cpp` the ordinary way. In a packaged app the worker is
 * forked from INSIDE `app.asar` and the package is unpacked BESIDE it
 * (`asarUnpack` in `electron-builder.yml`), so what this asks for is the unpacked
 * path: a real directory, which is what Node's ESM loader needs — it does not read
 * asar archives, and a native addon inside one cannot be loaded at all.
 *
 * The specifier is held in a variable rather than written inline, because a
 * BUNDLER can rewrite a literal `import("node-llama-cpp")` into `require(...)` in
 * a CommonJS output, and `require` of this package fails: measured 2026-10-10,
 * `ERR_REQUIRE_ASYNC_MODULE` — its ESM graph has a top-level await, so not even a
 * Node with `require(esm)` can load it that way.
 */
function librarySpecifier(): string {
  const here = typeof __filename === "string" ? __filename : "";
  const marker = `${sep}app.asar${sep}`;
  const at = here.indexOf(marker);
  if (at === -1) return "node-llama-cpp";
  return pathToFileURL(
    join(here.slice(0, at), "app.asar.unpacked", "node_modules", "node-llama-cpp", "dist", "index.js"),
  ).href;
}

/** Why the engine refused something, as a code the worker turns into a `failed` event. */
export class EngineError extends Error {
  readonly code: HostFailureCode;

  constructor(code: HostFailureCode, message: string) {
    super(message);
    this.name = "EngineError";
    this.code = code;
  }
}

export interface LoadChatOptions {
  readonly id: string;
  readonly title: string;
  readonly capabilities: readonly ModelCapability[];
  readonly modelPath: string;
  readonly contextTokens: number;
  /** The most context this load may use, in tokens; the catalogue's `contextCap`. */
  readonly contextCap?: number;
  /** The most tokens one answer may spend reasoning; the catalogue's `thoughtTokens`. */
  readonly thoughtTokens?: number;
  /** This model's own sampling; the catalogue's `sampling`. */
  readonly sampling?: CatalogueSampling;
  readonly gpuLayers: number | "auto";
  readonly threads: number;
}

export interface LoadEmbedderOptions {
  readonly id: string;
  readonly modelPath: string;
  readonly contextTokens: number;
  readonly threads: number;
}

export interface EmbedderInfo {
  readonly modelId: string;
  readonly dimensions: number;
}

/** What the engine reports as it works. */
export interface EngineSink {
  /** One visible chunk of an answer, while it is being written. */
  readonly onToken: (callId: number, text: string) => void;
  /** A line for the app's own log. Never shown to a user; never carries model output. */
  readonly log?: (message: string) => void;
}

export interface LlamaEngine {
  /** The machine as llama.cpp sees it. Loads the backend, and keeps it for the next call. */
  hardware(): Promise<HardwareReading>;
  loadChat(options: LoadChatOptions): Promise<LoadedModelInfo>;
  loadEmbedder(options: LoadEmbedderOptions): Promise<EmbedderInfo>;
  /** Writes one answer. `callId` names the call so `abort` can stop it. */
  complete(callId: number, request: CompletionRequest): Promise<CompletionResult>;
  /** Stops the call with that id. Any other id is an `unknown-call`. */
  abort(callId: number): void;
  embed(
    callId: number,
    texts: readonly string[],
  ): Promise<{ readonly dimensions: number; readonly vectors: Float32Array[] }>;
  /** Frees every model, the contexts and the llama instance itself. */
  unloadAll(): Promise<void>;
  /** The loaded chat model, as the agent loop wants it. */
  chat(id: string): ChatModel;
  /** The loaded embedder, as the knowledge base wants it. */
  embedder(id: string): Embedder;
}

/**
 * What the engine may be told about the world, and the one thing it is: HOW THE
 * LIBRARY IS REACHED.
 *
 * `node-llama-cpp` is loaded lazily and through a real `import()` (see
 * `librarySpecifier`), and the seam exists because of what this file is
 * responsible for rather than what the library is: one model at a time, a fresh
 * sequence per turn, the wrapper's own capabilities, the context it was loaded
 * with. Every one of those is provable with a stand-in library and a `*.test.ts`
 * beside this file, and provable no other way — a GGUF is gigabytes and this
 * repository has none. The app passes nothing, so production always gets the
 * real library.
 */
export interface EngineDeps {
  readonly library?: () => Promise<typeof import("node-llama-cpp")>;
}

interface LoadedChat {
  readonly id: string;
  readonly info: LoadedModelInfo;
  readonly model: LlamaModel;
  readonly context: LlamaContext;
  /**
   * The context's ONE sequence, taken here and kept.
   *
   * `LlamaContext.getSequence()` hands out the next free sequence and a context
   * created without a `sequences` option has exactly one, so a second call throws
   * `No sequences left`. The session keeps the first one — which is also where the
   * token meter lives, and therefore where this runtime's prompt and completion
   * counts come from.
   */
  readonly sequence: LlamaContextSequence;
  readonly chat: LlamaChat;
  readonly wrapper: ChatWrapper;
  /**
   * The per-model policy the load request carried (`contextCap`, `thoughtTokens`,
   * `sampling`). It lives here rather than on the request because it is a
   * property of the LOADED MODEL: the loop sends `messages`, `tools` and a token
   * ceiling per completion and knows nothing about how a model samples.
   */
  readonly policy: {
    readonly thoughtTokens?: number;
    readonly sampling?: CatalogueSampling;
  };
}

interface LoadedEmbedder {
  readonly id: string;
  readonly model: LlamaModel;
  readonly context: LlamaEmbeddingContext;
  readonly dimensions: number;
}

/**
 * The context the runtime loads a chat model with, when the entry states no cap
 * of its own. `recommend.ts` sizes its estimates at the same one, and a
 * catalogue entry that sets a `contextCap` above this is an entry whose `fit`
 * has to be measured again: the arithmetic there was built on this figure.
 */
export const LOAD_CONTEXT_TOKENS = 8192;

/**
 * One engine over one llama instance.
 *
 * `complete` and `embed` are the only async work; everything else is bookkeeping.
 * The two are strictly serialised — a generation holds the context sequence, and
 * a second one would corrupt the state rather than merely queue — so a caller
 * that starts two gets an `EngineError` with `refused`, which is the honest
 * answer to a caller's bug rather than a silent interleaving.
 */
export function createLlamaEngine(sink: EngineSink, deps: EngineDeps = {}): LlamaEngine {
  let llamaPromise: Promise<Llama> | null = null;
  let loadedChat: LoadedChat | null = null;
  let loadedEmbedder: LoadedEmbedder | null = null;
  let runningCall: number | null = null;
  let controller: AbortController | null = null;
  let adapterCalls = 0;
  const loadLibrary = deps.library ?? llamaCpp;

  async function llama(): Promise<Llama> {
    llamaPromise ??= createLlama(sink, loadLibrary);
    return await llamaPromise;
  }

  function adaptersNextCallId(): number {
    adapterCalls -= 1;
    return adapterCalls;
  }

  async function disposeChat(): Promise<void> {
    const loaded = loadedChat;
    loadedChat = null;
    if (loaded === null) return;
    try {
      loaded.chat.dispose();
      await loaded.context.dispose();
      await loaded.model.dispose();
    } catch (error) {
      sink.log?.(`assistant runtime: unloading a chat model failed: ${String(error)}`);
    }
  }

  async function disposeEmbedder(): Promise<void> {
    const loaded = loadedEmbedder;
    loadedEmbedder = null;
    if (loaded === null) return;
    try {
      await loaded.context.dispose();
      await loaded.model.dispose();
    } catch (error) {
      sink.log?.(`assistant runtime: unloading the embedder failed: ${String(error)}`);
    }
  }

  async function loadChat(options: LoadChatOptions): Promise<LoadedModelInfo> {
    if (runningCall !== null) {
      throw new EngineError("refused", "A generation is running; the model cannot be swapped under it.");
    }
    await disposeChat();
    const instance = await llama();
    const model = await instance.loadModel({ modelPath: options.modelPath, gpuLayers: options.gpuLayers });
    try {
      const contextSize = loadedContextTokens(options.contextTokens, options.contextCap);
      const context = await model.createContext({ contextSize, threads: options.threads });
      const sequence = context.getSequence();
      const { LlamaChat } = await loadLibrary();
      const chat = new LlamaChat({ contextSequence: sequence });
      const wrapper = chat.chatWrapper;
      const functionCalling = wrapperSupportsFunctions(wrapper) ? "native" : "text";
      loadedChat = {
        id: options.id,
        info: {
          id: options.id,
          title: options.title,
          capabilities: capabilitiesOf(options.capabilities, functionCalling),
          contextTokens: contextSize,
          wrapper: wrapper.wrapperName,
          functionCalling,
        },
        model,
        context,
        sequence,
        chat,
        wrapper,
        policy: {
          ...(options.thoughtTokens === undefined ? {} : { thoughtTokens: options.thoughtTokens }),
          ...(options.sampling === undefined ? {} : { sampling: options.sampling }),
        },
      };
      sink.log?.(
        `assistant runtime: "${options.id}" loaded with the ${wrapper.wrapperName} chat wrapper ` +
          `(${functionCalling === "native" ? "function calling" : "text fallback"}), context ` +
          `${String(contextSize)} tokens, ${String(model.gpuLayers)} layers on the GPU`,
      );
      return loadedChat.info;
    } catch (error) {
      await model.dispose();
      throw new EngineError("load", `The model could not be prepared: ${String(error)}`);
    }
  }

  async function loadEmbedder(options: LoadEmbedderOptions): Promise<EmbedderInfo> {
    if (runningCall !== null) {
      throw new EngineError("refused", "A generation is running; the embedder cannot be swapped under it.");
    }
    await disposeEmbedder();
    const instance = await llama();
    const model = await instance.loadModel({ modelPath: options.modelPath, gpuLayers: "auto" });
    try {
      const context = await model.createEmbeddingContext({
        contextSize: loadedContextTokens(options.contextTokens),
        threads: options.threads,
      });
      const dimensions = model.embeddingVectorSize;
      loadedEmbedder = { id: options.id, model, context, dimensions };
      sink.log?.(`assistant runtime: embedder "${options.id}" loaded, ${String(dimensions)} dimensions`);
      return { modelId: options.id, dimensions };
    } catch (error) {
      await model.dispose();
      throw new EngineError("load", `The embedding model could not be prepared: ${String(error)}`);
    }
  }

  async function complete(
    callId: number,
    request: CompletionRequest,
    onToken?: (text: string) => void,
  ): Promise<CompletionResult> {
    const loaded = loadedChat;
    if (loaded === null) throw new EngineError("load", "No chat model is loaded.");
    if (runningCall !== null) throw new EngineError("refused", "A generation is already running.");
    if (request.messages.some((message) => (message.images?.length ?? 0) > 0)) {
      throw new EngineError(
        "unsupported-images",
        "This runtime loads no vision model, so an image cannot be part of the conversation.",
      );
    }

    const running = new AbortController();
    controller = running;
    runningCall = callId;

    // THE SEQUENCE STARTS EMPTY. The model is loaded once and reused now, so
    // without this the previous turn's tokens would still sit in the context's
    // KV cache in front of a new conversation's first message — and the loop's
    // request, which carries the whole conversation it assembled, would be
    // answered with whatever else happened to be in the same window.
    await loaded.sequence.clearHistory();

    const meterBefore = loaded.sequence.tokenMeter.getState();
    const supportsFunctions = wrapperSupportsFunctions(loaded.wrapper);
    const filter = supportsFunctions ? null : createFenceFilter();
    const sampling = loaded.policy.sampling ?? {};
    // ONE token sink per call: main's channel by default (the worker posts an
    // event per chunk) and the caller's own callback when a caller in this
    // process asked for one, so an answer is never delivered twice.
    const emit = onToken ?? ((text: string): void => sink.onToken(callId, text));

    const meterAfter = (): { promptTokens: number; completionTokens: number } => {
      const after = loaded.sequence.tokenMeter.getState();
      return {
        promptTokens: Math.max(0, after.usedInputTokens - meterBefore.usedInputTokens),
        completionTokens: Math.max(0, after.usedOutputTokens - meterBefore.usedOutputTokens),
      };
    };

    try {
      let history = chatHistoryFrom(request.messages);
      let functions: ReturnType<typeof functionsFrom> | undefined;
      if (request.tools.length > 0) {
        if (supportsFunctions) {
          functions = functionsFrom(request.tools);
        } else {
          const block = fallbackToolsBlock(request.tools);
          if (block !== null) history = withSystemBlock(history, block);
        }
      }

      const response = await loaded.chat.generateResponse(history, {
        ...(functions === undefined ? {} : { functions, documentFunctionParams: true }),
        // The entry's own sampling, unless the request names a temperature: a
        // caller that sets one (the eval's determinism runs, the smoke test) is
        // asking for that temperature rather than for the model's tuned one.
        ...(request.temperature === undefined
          ? samplingOptions(sampling)
          : { ...samplingOptions(sampling), temperature: request.temperature }),
        // Half of the answer's tokens may go to reasoning, unless the entry
        // states a budget of its own. node-llama-cpp's own default is half the
        // CONTEXT, so a reasoning model (Qwen3.5 opens with a `thought`) spent
        // the whole answer thinking and stopped at `length`.
        ...(request.maxTokens === undefined
          ? {}
          : {
              maxTokens: request.maxTokens,
              budgets: {
                thoughtTokens: loaded.policy.thoughtTokens ?? Math.floor(request.maxTokens / 2),
              },
            }),
        signal: running.signal,
        stopOnAbortSignal: true,
        // `onResponseChunk` rather than `onTextChunk`: the latter carries only the
        // main response, so a user would see nothing while the model thinks. The
        // reasoning streams to the page as it is written, but it never reaches
        // the fence filter or the answer: see the note on `text` below.
        onResponseChunk: (chunk) => {
          if (chunk.type === "segment") {
            emit(chunk.text);
            return;
          }
          const text = filter === null ? chunk.text : filter.push(chunk.text);
          if (text !== "") emit(text);
        },
      });

      const fallback = filter?.finish() ?? null;
      const calls =
        response.functionCalls !== undefined && response.functionCalls.length > 0
          ? toolCallsFrom(response.functionCalls)
          : (fallback?.calls ?? []);
      // The answer is the main response only. The contract has one text field,
      // and a reasoning segment stored in it is replayed to the model on every
      // later turn as if it were something said to the user, in a window of 8 192
      // tokens. The page shows the reasoning while the turn runs and keeps the answer,
      // without the blank lines a template puts after the closed thought.
      return {
        text: fallback === null ? response.response.replace(/^\s*\n/, "") : fallback.text,
        toolCalls: calls,
        stopReason: calls.length > 0 ? "tool-calls" : stopReasonFrom(response.metadata.stopReason),
        ...meterAfter(),
      };
    } catch (error) {
      if (running.signal.aborted) {
        // The caller asked to stop. That is an ANSWER (`aborted`), not a failure:
        // the contract has a stop reason for it, and the agent loop treats it as
        // the user's decision rather than as a defect.
        const fallback = filter?.finish() ?? null;
        return {
          text: fallback?.text ?? "",
          toolCalls: [],
          stopReason: "aborted",
          ...meterAfter(),
        };
      }
      throw new EngineError("complete", `The model could not answer: ${String(error)}`);
    } finally {
      runningCall = null;
      controller = null;
    }
  }

  function abort(callId: number): void {
    if (runningCall !== callId) {
      throw new EngineError("unknown-call", "Nothing is running under that call id.");
    }
    controller?.abort();
  }

  async function embed(
    callId: number,
    texts: readonly string[],
  ): Promise<{ readonly dimensions: number; readonly vectors: Float32Array[] }> {
    const loaded = loadedEmbedder;
    if (loaded === null) throw new EngineError("load", "No embedding model is loaded.");
    if (runningCall !== null) throw new EngineError("refused", "A generation is already running.");
    runningCall = callId;
    try {
      const vectors: Float32Array[] = [];
      for (const text of texts) {
        const embedding = await loaded.context.getEmbeddingFor(text);
        vectors.push(normalise(embedding.vector, loaded.dimensions));
      }
      return { dimensions: loaded.dimensions, vectors };
    } catch (error) {
      throw new EngineError("embed", `The text could not be embedded: ${String(error)}`);
    } finally {
      runningCall = null;
    }
  }

  async function unloadAll(): Promise<void> {
    if (runningCall !== null) {
      controller?.abort();
      throw new EngineError("refused", "A generation is running; wait for it or abort it first.");
    }
    await disposeChat();
    await disposeEmbedder();
    const pending = llamaPromise;
    llamaPromise = null;
    if (pending !== null) {
      try {
        await (await pending).dispose();
      } catch (error) {
        sink.log?.(`assistant runtime: disposing the llama instance failed: ${String(error)}`);
      }
    }
  }

  return {
    async hardware(): Promise<HardwareReading> {
      const instance = await llama();
      const ram = await instance.getRamState();
      const vram = await instance.getVramState();
      const backend = instance.supportsGpuOffloading && instance.gpu !== false ? instance.gpu : "cpu";
      return {
        totalRamBytes: ram.total,
        freeRamBytes: process.platform === "darwin" ? availableMacRamBytes(process.getSystemMemoryInfo()) : ram.free,
        cpuThreads: instance.cpuMathCores,
        backend,
        deviceNames: await instance.getGpuDeviceNames(),
        vramBytes: vram.total,
        unifiedVramBytes: vram.unifiedSize,
        usedVramBytes: vram.used,
      };
    },
    loadChat,
    loadEmbedder,
    complete,
    abort,
    embed,
    unloadAll,
    chat(id: string): ChatModel {
      const loaded = loadedChat;
      if (loaded === null || loaded.id !== id) {
        throw new EngineError("load", "That chat model is not the one that is loaded.");
      }
      return {
        info: loaded.info,
        complete: async (request, signal, onToken) => {
          if (signal.aborted) throw new EngineError("unknown-call", "The turn was aborted before it started.");
          const callId = adaptersNextCallId();
          const stop = (): void => {
            try {
              abort(callId);
            } catch {
              // The call already finished, so the late abort is a no-op — which
              // is exactly what an `AbortSignal` that fires after the answer
              // should be.
            }
          };
          signal.addEventListener("abort", stop, { once: true });
          try {
            return await complete(callId, request, onToken);
          } finally {
            signal.removeEventListener("abort", stop);
          }
        },
      };
    },
    embedder(id: string): Embedder {
      const loaded = loadedEmbedder;
      if (loaded === null || loaded.id !== id) {
        throw new EngineError("load", "That embedding model is not the one that is loaded.");
      }
      return {
        modelId: loaded.id,
        dimensions: loaded.dimensions,
        embed: async (texts, signal) => {
          if (signal.aborted) throw new EngineError("unknown-call", "The embedding was aborted before it started.");
          const result = await embed(adaptersNextCallId(), texts);
          return result.vectors;
        },
      };
    },
  };
}

/**
 * The llama instance for this process, built for the best backend this machine
 * can actually LOAD.
 *
 * `build: "never"` and `skipDownload: true` are the two options that keep a
 * failed binary from becoming a network request or a compiler invocation; see
 * the module header. A GPU build that does not load is followed by the CPU build:
 * node-llama-cpp's own pre-load test cannot run in this process (the patch in
 * `patches/` says why), so a load error is the only verdict there is.
 */
async function createLlama(sink: EngineSink, loadLibrary: () => Promise<typeof import("node-llama-cpp")>): Promise<Llama> {
  const { getLlama, getLlamaGpuTypes, LlamaLogLevel } = await loadLibrary();
  let gpu: "vulkan" | "metal" | false = false;
  try {
    const supported = await getLlamaGpuTypes("supported");
    // Not simply the first supported type: that is CUDA on a machine with its
    // toolkit, and no CUDA build is packaged.
    gpu = supported.find((type) => type === "vulkan" || type === "metal") ?? false;
  } catch (error) {
    sink.log?.(`assistant runtime: no GPU backend could be tested, using the CPU: ${String(error)}`);
  }
  const load = (backend: typeof gpu) =>
    getLlama({ gpu: backend, build: "never", skipDownload: true, usePrebuiltBinaries: true, logLevel: LlamaLogLevel.warn });
  if (gpu === false) return await load(false);
  try {
    return await load(gpu);
  } catch (error) {
    sink.log?.(`assistant runtime: the ${gpu} build did not load, using the CPU: ${String(error)}`);
    return await load(false);
  }
}

/**
 * The context a model is loaded with: the entry's cap when it states one,
 * otherwise the runtime's own figure, and never more than the model was trained
 * for.
 *
 * `contextTokens: 0` means "not known" — a search result, whose header nobody has
 * read yet — and is answered with the cap, or with the runtime's default when
 * there is none, rather than with zero.
 */
function loadedContextTokens(contextTokens: number, cap?: number): number {
  const ceiling = cap ?? LOAD_CONTEXT_TOKENS;
  return contextTokens > 0 ? Math.min(contextTokens, ceiling) : ceiling;
}

/**
 * A model's own sampling, as the library's generation options.
 *
 * Only the fields the entry actually states are passed: node-llama-cpp's own
 * defaults are what a model gets until somebody measures what it wants, and a
 * value written in here that no measurement produced would be exactly the guess
 * the per-entry block exists to avoid.
 */
function samplingOptions(sampling: CatalogueSampling): {
  readonly temperature?: number;
  readonly topP?: number;
  readonly topK?: number;
  readonly repeatPenalty?: { readonly penalty: number };
} {
  return {
    ...(sampling.temperature === undefined ? {} : { temperature: sampling.temperature }),
    ...(sampling.topP === undefined ? {} : { topP: sampling.topP }),
    ...(sampling.topK === undefined ? {} : { topK: sampling.topK }),
    ...(sampling.repeatPenalty === undefined ? {} : { repeatPenalty: { penalty: sampling.repeatPenalty } }),
  };
}

/**
 * The capabilities the loop sees, as the WRAPPER decides them.
 *
 * `tools` is the one capability this runtime can know better than the entry that
 * asked for it: whether a model's own template can be driven with `functions` is
 * a fact about the resolved wrapper, and the entry's list is a claim written by
 * whoever curated it. So the wrapper's answer wins in both directions, an entry
 * that claims no `tools` gets them when its template supports them and a `tools`
 * claim on a template the library cannot drive with `functions` is dropped
 * rather than left standing. What the fallback does is unaffected: it is what
 * `complete` uses whenever the wrapper cannot call functions.
 */
function capabilitiesOf(
  given: readonly ModelCapability[],
  functionCalling: LoadedModelInfo["functionCalling"],
): readonly ModelCapability[] {
  const others = given.filter((capability) => capability !== "tools");
  return functionCalling === "native" ? [...others, "tools"] : others;
}

/**
 * Whether this wrapper can be driven with `functions` at all.
 *
 * The library's own test is `chatWrapper.settings.functions != null` (it is
 * written that way inside `LlamaChat`), and a wrapper without those settings is
 * a template whose function-calling syntax node-llama-cpp does not know — which
 * is exactly when the contract's text fallback is wanted.
 */
function wrapperSupportsFunctions(wrapper: ChatWrapper): boolean {
  const settings = wrapper.settings as { readonly functions?: unknown };
  return settings.functions !== undefined && settings.functions !== null;
}

/** The tools' system block, appended to the conversation's own system message when there is one. */
function withSystemBlock(
  history: ReturnType<typeof chatHistoryFrom>,
  block: string,
): ReturnType<typeof chatHistoryFrom> {
  const first = history[0];
  if (first !== undefined && first.type === "system" && typeof first.text === "string") {
    return [{ type: "system", text: `${first.text}\n\n${block}` }, ...history.slice(1)];
  }
  return [{ type: "system", text: block }, ...history];
}

/** L2-normalised, and padded to `dimensions` if the model answered with fewer. */
function normalise(vector: Float32Array | readonly number[], dimensions: number): Float32Array {
  const out = new Float32Array(dimensions);
  const count = Math.min(dimensions, vector.length);
  let sum = 0;
  for (let index = 0; index < count; index += 1) {
    const value = vector[index] ?? 0;
    out[index] = value;
    sum += value * value;
  }
  const norm = Math.sqrt(sum);
  if (norm > 0 && Number.isFinite(norm)) {
    for (let index = 0; index < count; index += 1) out[index] = (out[index] ?? 0) / norm;
  }
  return out;
}
