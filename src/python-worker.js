import debuggerSource from "./python-debugger.py?raw";

const runtimeUrl = "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/";
const outputLimit = 200_000;

self.onmessage = async ({ data: { code, inputBuffer, debug } }) => {
  try {
    const { loadPyodide } = await import(/* @vite-ignore */ runtimeUrl + "pyodide.mjs");
    const python = await loadPyodide({ indexURL: runtimeUrl });
    const inputLength = new Int32Array(inputBuffer, 0, 1);
    const inputBytes = new Uint8Array(inputBuffer, Int32Array.BYTES_PER_ELEMENT);
    const inputDecoder = new TextDecoder();
    let remainingOutput = outputLimit;

    function outputStream(type) {
      const decoder = new TextDecoder();
      return {
        write(bytes) {
          if (remainingOutput > 0) {
            const chunk = bytes.subarray(0, remainingOutput);
            remainingOutput -= chunk.length;
            const text = decoder.decode(chunk, { stream: remainingOutput > 0 });
            if (text) self.postMessage({ type, text });
            if (remainingOutput === 0) {
              self.postMessage({ type: "stderr", text: "\n[Достигнат е лимитът за изход.]\n" });
            }
          }
          return bytes.length;
        },
      };
    }

    python.setStdout(outputStream("stdout"));
    python.setStderr(outputStream("stderr"));
    python.setStdin({
      isatty: true,
      stdin() {
        Atomics.store(inputLength, 0, -1);
        self.postMessage({ type: "input" });
        Atomics.wait(inputLength, 0, -1);
        const length = Atomics.load(inputLength, 0);
        return inputDecoder.decode(inputBytes.slice(0, length));
      },
    });

    self.postMessage({ type: "running" });
    if (debug) {
      const command = new Int32Array(debug.commandBuffer);
      python.registerJsModule("playground_debug", {
        get_breakpoints: () => JSON.stringify(debug.breakpoints),
        get_source: () => code,
        pause(line, scope, variables) {
          Atomics.store(command, 0, 0);
          self.postMessage({ type: "paused", line, scope, variables: JSON.parse(variables) });
          Atomics.wait(command, 0, 0);
          return ["", "continue", "stepInto", "stepOver"][Atomics.load(command, 0)];
        },
      });
      // Separate setup globals keep debugger helpers out of the user's code and locals.
      const setupGlobals = python.runPython("dict()");
      try {
        setupGlobals.set("user_globals", python.globals);
        python.runPython(debuggerSource, { globals: setupGlobals, filename: "<playground-debugger>" });
        await python.runPythonAsync("await execute()", { globals: setupGlobals });
      } finally {
        setupGlobals.destroy();
      }
    } else {
      const result = await python.runPythonAsync(code, { filename: "main.py" });
      result?.destroy?.();
    }
    self.postMessage({ type: "done" });
  } catch (error) {
    self.postMessage({ type: "failed", text: String(error) });
  }
};
