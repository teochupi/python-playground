import json
import sys
from itertools import islice

from playground_debug import get_breakpoints, get_source, pause
from pyodide.code import eval_code_async


def describe_value(value, depth=0):
    kind = type(value)
    if kind is str or kind is bytes:
        return repr(value[:100]) + ("…" if len(value) > 100 else "")
    if kind is int and value.bit_length() > 320:
        return f"<int, {value.bit_length()} bits>"
    if kind is int or kind is float or kind is complex or kind is bool or value is None:
        return repr(value)
    if depth < 2:
        if kind is dict:
            parts = (f"{describe_value(key, depth + 1)}: {describe_value(item, depth + 1)}"
                     for key, item in islice(value.items(), 5))
            return "{" + ", ".join(parts) + (", …" if len(value) > 5 else "") + "}"
        if kind is list or kind is tuple:
            opening, closing = ("[", "]") if kind is list else ("(", ")")
            parts = (describe_value(item, depth + 1) for item in islice(value, 5))
            suffix = ", …" if len(value) > 5 else "," if kind is tuple and len(value) == 1 else ""
            return opening + ", ".join(parts) + suffix + closing
    return f"<{type.__getattribute__(kind, '__name__')}>"


def make_trace(breakpoints):
    command = "continue" if breakpoints else "stepInto"
    step_frames = ()

    def trace_lines(frame, event, arg):
        nonlocal command, step_frames
        if event != "line":
            return trace_lines
        if (frame.f_lineno not in breakpoints
                and command != "stepInto"
                and (command != "stepOver" or frame not in step_frames)):
            return trace_lines

        variables = []
        for name, value in frame.f_locals.items():
            if name.startswith("__") or name == "_pyodide_core":
                continue
            variables.append((name, describe_value(value)[:400]))
            if len(variables) == 100:
                break

        command = pause(frame.f_lineno, frame.f_code.co_name, json.dumps(variables))
        step_frames = ()
        if command == "stepOver":
            current = frame
            frames = []
            while current is not None:
                frames.append(current)
                current = current.f_back
            step_frames = tuple(frames)
        return trace_lines

    def trace_calls(frame, event, arg):
        if frame.f_code.co_filename == "main.py":
            return trace_lines
        return None

    return trace_calls


async def execute():
    sys.settrace(make_trace(set(json.loads(get_breakpoints()))))
    try:
        # Script mode keeps the final expression on its original source line.
        await eval_code_async(get_source(), user_globals, filename="main.py", return_mode="none")
    finally:
        sys.settrace(None)
