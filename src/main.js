import { EditorView, basicSetup } from "codemirror";
import { python } from "@codemirror/lang-python";
import { oneDark } from "@codemirror/theme-one-dark";
import { decodeShareHash, encodeShareHash } from "./share-link.js";
import {
  breakpointLines, clearBreakpoints, debugEditorExtensions, lockDebugEditor, updateDebugSnapshot,
} from "./debug-editor.js";
import "./style.css";

const example = `# Натисни Run и въведи име в конзолата.

def greet(name):
    return f"Здравей, {name}!"


name = input("Как се казваш? ")
print(greet(name))
`;
const encoder = new TextEncoder();
const maxInputBytes = 16_384;
const get = (id) => document.getElementById(id);
const run = get("run");
const debugButton = get("debug");
const debugControls = get("debug-controls");
const debugCommands = debugControls.querySelectorAll("button");
const variablesPanel = get("variables");
const variablesEmpty = get("variables-empty");
const debugScope = get("debug-scope");
const debugValues = get("debug-values");
const stop = get("stop");
const status = get("status");
const output = get("output");
const emptyConsole = get("console-empty");
const form = get("stdin");
const answer = get("answer");
const notice = get("notice");
const shareResult = get("share-result");
const shareForm = get("share-form");
const shareExpiration = get("share-expiration");
const createShare = get("create-share");
const shareLink = get("share-link");
const shareUrl = get("share-url");
const shareButton = get("share");
const shareFeedback = get("share-feedback");
const cursorPosition = get("cursor-position");
let activeWorker;
let inputBuffer;
let debugCommand;
let debugPaused = false;
let isolationReady = false;
let loadingShare = false;
let sharing = false;
let shareLoadId = 0;
let shareLoadController;

function updateButtons() {
  run.disabled = !isolationReady || Boolean(activeWorker) || loadingShare;
  debugButton.disabled = run.disabled;
  shareButton.disabled = loadingShare || sharing;
  createShare.disabled = loadingShare || sharing;
  shareExpiration.disabled = sharing;
}

function setStatus(label, state) {
  status.textContent = label;
  status.dataset.state = state;
}

function showOutput() {
  emptyConsole.hidden = true;
  output.hidden = false;
}

function showShare(open) {
  shareResult.hidden = !open;
  shareButton.setAttribute("aria-expanded", String(open));
}

const editor = new EditorView({
  doc: example,
  extensions: [
    debugEditorExtensions, basicSetup, python(), oneDark,
    EditorView.contentAttributes.of({ "aria-label": "Python редактор" }),
    EditorView.updateListener.of(({ state, selectionSet, docChanged }) => {
      if (!selectionSet && !docChanged) return;
      const position = state.selection.main.head;
      const line = state.doc.lineAt(position);
      cursorPosition.textContent = `Ред ${line.number}, кол. ${position - line.from + 1}`;
    }),
  ],
  parent: get("editor"),
});

async function loadSharedCode() {
  const loadId = ++shareLoadId;
  shareLoadController?.abort();
  const controller = new AbortController();
  shareLoadController = controller;
  const hash = location.hash;
  const storedShare = hash.startsWith("#s=");
  loadingShare = true;
  if (debugCommand) finish("Спряно", "stopped");
  editor.dom.inert = true;
  updateButtons();
  notice.textContent = storedShare ? "Зареждане на споделения код…" : "";
  showShare(false);
  let code = example;
  let message = "";
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    code = await decodeShareHash(hash, controller.signal) ?? example;
  } catch (error) {
    if (storedShare) {
      code = "";
      if (error.cause === 404 || error.cause === 410) {
        message = "Линкът е изтекъл или не съществува";
      } else {
        message = "Споделеният код не можа да се зареди. Презареди страницата, за да опиташ отново.";
      }
    } else {
      message = "Линкът към кода е невалиден. Зареден е примерният код.";
    }
  } finally {
    clearTimeout(timeout);
  }
  if (loadId !== shareLoadId) return;
  notice.textContent = message;
  if (code !== editor.state.doc.toString()) {
    editor.dispatch({
      changes: { from: 0, to: editor.state.doc.length, insert: code },
      effects: clearBreakpoints.of(null),
    });
  }
  editor.dom.inert = false;
  loadingShare = false;
  updateButtons();
}

window.addEventListener("hashchange", loadSharedCode);
loadSharedCode();

shareButton.addEventListener("click", () => {
  const opening = shareResult.hidden;
  showShare(opening);
  if (opening) shareExpiration.focus();
});

shareExpiration.addEventListener("change", () => {
  shareLink.hidden = true;
  shareFeedback.textContent = "";
});

shareForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (sharing || loadingShare) return;
  const loadId = shareLoadId;
  sharing = true;
  updateButtons();
  shareLink.hidden = true;
  shareFeedback.textContent = "Записване на кода…";
  let hash;
  try {
    hash = await encodeShareHash(editor.state.doc.toString(), shareExpiration.value);
  } catch (error) {
    if (loadId === shareLoadId) {
      shareFeedback.textContent = error.cause === 429
        ? "Изчакай малко, преди да създадеш нов линк."
        : "Кодът не можа да се запише. Опитай отново.";
    }
    return;
  } finally {
    sharing = false;
    updateButtons();
  }
  if (loadId !== shareLoadId) return;
  if (hash === null) {
    shareFeedback.textContent = "Кодът надхвърля лимита от 1 MiB за споделяне.";
    return;
  }
  const url = new URL(location.href);
  url.hash = hash;
  shareUrl.value = url.href;
  shareFeedback.textContent = "";
  shareLink.hidden = false;
  const isLocal = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  const localMessage = isLocal
    ? " Адресът е локален. За споделяне използвай публикувания сайт."
    : " Всеки с линка може да види записания код.";
  try {
    await navigator.clipboard.writeText(url.href);
    shareFeedback.textContent = "Линкът е копиран." + localMessage;
  } catch {
    shareUrl.select();
    shareFeedback.textContent = "Копирай линка от избраното поле." + localMessage;
  }
});

document.addEventListener("pointerdown", (event) => {
  if (!shareResult.contains(event.target) && !shareButton.contains(event.target)) showShare(false);
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !shareResult.hidden) {
    showShare(false);
    shareButton.focus();
  }
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !run.disabled) {
    event.preventDefault();
    run.click();
  }
});

let pendingOutput = [];
let outputFrame;

function flushOutput() {
  cancelAnimationFrame(outputFrame);
  outputFrame = undefined;
  output.append(...pendingOutput);
  pendingOutput = [];
  output.scrollTop = output.scrollHeight;
}

function appendOutput(text, type = "stdout") {
  const last = pendingOutput.at(-1);
  if (last?.className === type) {
    last.textContent += text;
  } else {
    const span = document.createElement("span");
    span.className = type;
    span.textContent = text;
    pendingOutput.push(span);
  }
  outputFrame ??= requestAnimationFrame(flushOutput);
}

function finish(label, state) {
  activeWorker?.terminate();
  activeWorker = undefined;
  inputBuffer = undefined;
  if (debugCommand) {
    debugCommand = undefined;
    setDebugRunning();
    lockDebugEditor(editor, false);
  }
  form.hidden = true;
  stop.disabled = true;
  updateButtons();
  setStatus(label, state);
}

function setDebugRunning() {
  debugPaused = false;
  for (const button of debugCommands) button.disabled = true;
  updateDebugSnapshot(editor, null);
  debugScope.textContent = "";
  debugValues.replaceChildren();
  debugValues.hidden = true;
  variablesEmpty.textContent = "Променливите се показват при пауза.";
  variablesEmpty.hidden = false;
}

function showDebugPause(line, scope, variables) {
  debugPaused = true;
  for (const button of debugCommands) button.disabled = false;
  updateDebugSnapshot(editor, line, scope, variables);
  setStatus(`Пауза · ред ${line}`, "waiting");
  debugScope.textContent = scope === "<module>" ? "main.py" : scope;
  debugValues.replaceChildren(...variables.map(([name, value]) => {
    const row = document.createElement("div");
    const term = document.createElement("dt");
    const description = document.createElement("dd");
    term.textContent = name;
    description.textContent = value;
    row.append(term, description);
    return row;
  }));
  debugValues.hidden = variables.length === 0;
  variablesEmpty.textContent = "В текущия обхват няма променливи.";
  variablesEmpty.hidden = variables.length > 0;
}

debugControls.addEventListener("click", event => {
  const command = event.target.closest("button")?.dataset.debugCommand;
  if (!command || !debugCommand || !debugPaused) return;
  setDebugRunning();
  setStatus("Изпълнява се", "running");
  Atomics.store(debugCommand, 0, Number(command));
  Atomics.notify(debugCommand, 0);
});

function startExecution(debugging) {
  if (!isolationReady || activeWorker || loadingShare) return;
  flushOutput();
  showOutput();
  output.replaceChildren();
  notice.textContent = "";
  answer.value = "";
  debugControls.hidden = !debugging;
  variablesPanel.hidden = !debugging;
  if (debugging) setDebugRunning();
  stop.disabled = false;
  setStatus("Зареждане на Python…", "loading");

  try {
    const worker = new Worker(new URL("./python-worker.js", import.meta.url), { type: "module" });
    activeWorker = worker;
    updateButtons();
    inputBuffer = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT + maxInputBytes);
    let debug;
    if (debugging) {
      debugCommand = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
      debug = { commandBuffer: debugCommand.buffer, breakpoints: breakpointLines(editor) };
      lockDebugEditor(editor, true);
    }
    worker.onmessage = ({ data: { type, text, line, scope, variables } }) => {
      if (worker !== activeWorker) return;
      switch (type) {
        case "running":
          setStatus("Изпълнява се", "running");
          break;
        case "stdout":
        case "stderr":
          appendOutput(text, type);
          break;
        case "input":
          flushOutput();
          setStatus("Очаква вход", "waiting");
          form.hidden = false;
          answer.focus();
          break;
        case "paused":
          flushOutput();
          showDebugPause(line, scope, variables);
          break;
        case "done":
          finish("Завършено", "ready");
          break;
        case "failed":
          appendOutput(text + "\n", "stderr");
          finish("Грешка", "error");
          break;
      }
    };
    worker.onerror = (error) => {
      if (worker !== activeWorker) return;
      appendOutput(error.message || "Python средата не можа да се зареди.", "stderr");
      finish("Грешка", "error");
    };
    worker.postMessage({ code: editor.state.doc.toString(), inputBuffer, debug });
  } catch (error) {
    appendOutput(String(error), "stderr");
    finish("Грешка", "error");
  }
}

run.addEventListener("click", () => startExecution(false));
debugButton.addEventListener("click", () => startExecution(true));

stop.addEventListener("click", () => {
  if (!activeWorker) return;
  appendOutput("\n[Изпълнението е спряно.]\n", "system");
  finish("Спряно", "stopped");
  run.focus();
});

form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!inputBuffer || form.hidden) return;
  const bytes = encoder.encode(answer.value);
  if (bytes.length > maxInputBytes) {
    notice.textContent = "Въведеният ред е твърде дълъг.";
    return;
  }
  const length = new Int32Array(inputBuffer, 0, 1);
  new Uint8Array(inputBuffer, Int32Array.BYTES_PER_ELEMENT).set(bytes);
  appendOutput(answer.value + "\n", "echo");
  answer.value = "";
  notice.textContent = "";
  form.hidden = true;
  setStatus("Изпълнява се", "running");
  Atomics.store(length, 0, bytes.length);
  Atomics.notify(length, 0);
});

async function prepareConsole() {
  if (!crossOriginIsolated && "serviceWorker" in navigator && !navigator.serviceWorker.controller) {
    await navigator.serviceWorker.register("./console-isolation.js");
    if (!navigator.serviceWorker.controller) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 6000);
        navigator.serviceWorker.addEventListener("controllerchange", () => {
          clearTimeout(timer);
          resolve();
        }, { once: true });
      });
    }
    if (navigator.serviceWorker.controller) {
      location.reload();
      return;
    }
  }
  if (!crossOriginIsolated || typeof SharedArrayBuffer === "undefined") {
    throw new Error("Интерактивната конзола изисква HTTPS или localhost и поддръжка на Service Worker.");
  }
  isolationReady = true;
  updateButtons();
  setStatus("Готово", "ready");
}

document.documentElement.dataset.appReady = "true";
prepareConsole().catch((error) => {
  setStatus("Конзолата е недостъпна", "error");
  showOutput();
  output.textContent = error.message;
});
