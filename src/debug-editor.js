import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { Compartment, EditorState, RangeSet, StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, GutterMarker, WidgetType, gutter, keymap } from "@codemirror/view";

const toggleBreakpoint = StateEffect.define();
export const clearBreakpoints = StateEffect.define();
const showDebugSnapshot = StateEffect.define();
const debugReadOnly = new Compartment();

const breakpoints = StateField.define({
  create: () => new Set(),
  update(positions, transaction) {
    let updated = positions;
    if (transaction.docChanged) {
      updated = new Set([...positions].map(position =>
        transaction.newDoc.lineAt(transaction.changes.mapPos(position, 1)).from));
    }
    for (const effect of transaction.effects) {
      if (effect.is(clearBreakpoints)) updated = new Set();
      if (effect.is(toggleBreakpoint)) {
        updated = new Set(updated);
        if (updated.has(effect.value)) updated.delete(effect.value);
        else updated.add(effect.value);
      }
    }
    return updated;
  },
});

class BreakpointMarker extends GutterMarker {
  elementClass = "breakpoint-marker";
}

const breakpointMarker = new BreakpointMarker();
const debugDecorations = StateField.define({
  create: () => Decoration.none,
  update(current, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(showDebugSnapshot)) return effect.value;
    }
    return current.map(transaction.changes);
  },
  provide: field => EditorView.decorations.from(field),
});

class InlineValues extends WidgetType {
  constructor(labels) {
    super();
    this.labels = labels;
  }

  eq(other) {
    return this.labels.length === other.labels.length
      && this.labels.every((label, index) => label === other.labels[index]);
  }

  toDOM(view) {
    const document = view.dom.ownerDocument;
    const group = document.createElement("span");
    group.className = "debug-inline-values";
    group.setAttribute("aria-hidden", "true");
    for (const label of this.labels) {
      const hint = document.createElement("span");
      hint.className = "debug-inline-value";
      hint.textContent = label;
      hint.title = label;
      group.append(hint);
    }
    return group;
  }
}

const isScope = name => ["FunctionDefinition", "ClassDefinition", "LambdaExpression"].includes(name);

function inlineHints(state, line, scopeName, variables) {
  const tree = ensureSyntaxTree(state, line.to, 35) ?? syntaxTree(state);
  let scope = tree.topNode;
  if (scopeName !== "<module>") {
    for (let node = tree.resolveInner(line.to, -1); node; node = node.parent) {
      if (!isScope(node.name)) continue;
      scope = node;
      break;
    }
  }

  const remaining = new Map(variables);
  const hints = new Map();
  tree.iterate({
    from: scope.from,
    to: line.to,
    enter(node) {
      if (!remaining.size || node.from > line.to || node.to < scope.from) return false;
      if (isScope(node.name) && (node.from > scope.from || node.to < scope.to)) return false;
      if (node.name !== "VariableName" || node.from < scope.from) return;
      const name = state.sliceDoc(node.from, node.to);
      if (!remaining.has(name)) return;
      const end = state.doc.lineAt(node.from).to;
      if (!hints.has(end)) hints.set(end, []);
      hints.get(end).push(`${name} = ${remaining.get(name)}`);
      remaining.delete(name);
    },
  });
  return [...hints].map(([end, labels]) =>
    Decoration.widget({ widget: new InlineValues(labels), side: 1 }).range(end));
}

function toggleAt(view, position) {
  if (view.state.readOnly) return false;
  view.dispatch({ effects: toggleBreakpoint.of(view.state.doc.lineAt(position).from) });
  return true;
}

export const debugEditorExtensions = [
  breakpoints,
  debugDecorations,
  debugReadOnly.of([]),
  gutter({
    class: "breakpoint-gutter",
    renderEmptyElements: true,
    markers: view => RangeSet.of([...view.state.field(breakpoints)]
      .map(position => breakpointMarker.range(position)), true),
    domEventHandlers: {
      mousedown: (view, line, event) => event.button === 0 && toggleAt(view, line.from),
    },
  }),
  keymap.of([{ key: "F9", run: view => toggleAt(view, view.state.selection.main.head) }]),
];

export function breakpointLines(view) {
  return [...view.state.field(breakpoints)].map(position => view.state.doc.lineAt(position).number);
}

export function lockDebugEditor(view, locked) {
  view.dispatch({ effects: debugReadOnly.reconfigure(locked ? EditorState.readOnly.of(true) : []) });
}

export function updateDebugSnapshot(view, lineNumber, scope, variables = []) {
  if (!(lineNumber >= 1 && lineNumber <= view.state.doc.lines)) {
    view.dispatch({ effects: showDebugSnapshot.of(Decoration.none) });
    return;
  }
  const line = view.state.doc.line(lineNumber);
  const decorations = Decoration.set([
    Decoration.line({ class: "debug-paused-line" }).range(line.from),
    ...inlineHints(view.state, line, scope, variables),
  ], true);
  view.dispatch({
    effects: [showDebugSnapshot.of(decorations), EditorView.scrollIntoView(line.from, { y: "center" })],
  });
}
