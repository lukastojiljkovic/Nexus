import type { ReactElement, ReactNode } from "react"; // types alone: React's stand-in is made from this file

/**
 * A form that is driven by hand, for the tests: they run without a DOM, and what a form sends is decided in its
 * handlers, which its markup does not show. The hooks keep their state here, and every step draws the component once
 * more, as React does after a change. The components it returns are found but not drawn, unless the test names them.
 *
 * Every component that is drawn has a state of its own for as long as it stands at its place, and loses it when something
 * else is drawn there, as in React. Effects run after each drawing, and are cleaned up when their component goes.
 *
 * A test file puts `hooks` in the place of React's own:
 * `vi.mock("react", async (original) => ({ ...(await original<object>()), ...(await import("./drivenComponent.js")).hooks }))`
 */
interface Effect {
  deps: readonly unknown[] | undefined;
  /** What still has to run after this drawing. */
  due: (() => void | (() => void)) | null;
  cleanUp: (() => void) | void;
}
interface Instance {
  readonly cells: unknown[];
  readonly effects: Map<number, Effect>;
}
let instances = new Map<string, Instance>();
let drawing: Instance = { cells: [], effects: new Map() };
let next = 0;
let changed = false;

function useState<T>(initial: T | (() => T)): [T, (value: T | ((before: T) => T)) => void] {
  const at = next;
  next += 1;
  const { cells } = drawing;
  if (at === cells.length) cells.push(typeof initial === "function" ? (initial as () => T)() : initial);
  const set = (value: T | ((before: T) => T)): void => {
    cells[at] = typeof value === "function" ? (value as (before: T) => T)(cells[at] as T) : value;
    changed = true;
  };
  return [cells[at] as T, set];
}

const same = (a: readonly unknown[] | undefined, b: readonly unknown[] | undefined): boolean =>
  a !== undefined && b !== undefined && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));

/** The value from before for as long as the dependencies are the same. */
function keep<T>(make: () => T, deps?: readonly unknown[]): T {
  const { cells } = drawing;
  const before = cells[next] as { value: T; deps: readonly unknown[] | undefined } | undefined;
  const held = before !== undefined && same(before.deps, deps) ? before : { value: make(), deps };
  cells[next] = held;
  next += 1;
  return held.value;
}

export const hooks = {
  useState,
  useRef: <T>(initial: T) => useState({ current: initial })[0],
  useId: () => useState(`id-${next}`)[0],
  useCallback: <T>(callback: T, deps?: readonly unknown[]) => keep(() => callback, deps),
  useMemo: keep,
  useEffect(run: () => void | (() => void), deps?: readonly unknown[]): void {
    const at = next;
    next += 1;
    if (at === drawing.cells.length) drawing.cells.push(null);
    const before = drawing.effects.get(at);
    if (before === undefined) drawing.effects.set(at, { deps, due: run, cleanUp: undefined });
    else if (!same(before.deps, deps)) Object.assign(before, { deps, due: run });
  },
};

type Props = Record<string, unknown>;
interface Drawn {
  element: ReactElement<Props>;
  form: Props | null;
}

const isElement = (node: ReactNode): node is ReactElement<Props> => typeof node === "object" && node !== null && "props" in node;
const nameOf = ({ type }: ReactElement): string => (typeof type === "string" ? type : (type as { name: string }).name);

/** Calls the component at `place` with the state it has there. */
function call(component: (props: Props) => ReactNode, props: Props, place: string, stands: Set<string>): ReactNode {
  const outer = [drawing, next] as const;
  drawing = instances.get(place) ?? { cells: [], effects: new Map() };
  instances.set(place, drawing);
  stands.add(place);
  next = 0;
  try {
    return component(props);
  } finally {
    [drawing, next] = outer;
  }
}

/** Every element of what a component returned, in the order it is read, with the form it stands in. */
function drawn(node: ReactNode, parts: readonly unknown[], place: string, stands: Set<string>, form: Props | null = null): Drawn[] {
  if (Array.isArray(node)) return node.flatMap((child: ReactNode, at) => drawn(child, parts, `${place}/${at}`, stands, form));
  if (!isElement(node)) return [];
  const here = `${place}<${nameOf(node)} ${node.key ?? ""}>`;
  const inside = node.type === "form" ? node.props : form;
  if (parts.includes(node.type)) {
    const content = call(node.type as (props: Props) => ReactNode, node.props, here, stands);
    return [{ element: node, form }, ...drawn(content, parts, here, stands, inside)];
  }
  // An element of the page is in its ref while it stands there.
  if (typeof node.type === "string" && node.props.ref != null) (node.props.ref as { current: unknown }).current ??= node.props;
  return [{ element: node, form }, ...drawn(node.props.children as ReactNode, parts, here, stands, inside)];
}

function clean(effect: Effect): void {
  effect.cleanUp?.();
  effect.cleanUp = undefined;
}

/** Draws until nothing changes any more: an effect may have set a state at once. */
function draw(component: (props: Props) => ReactNode, props: Props, parts: readonly unknown[]): Drawn[] {
  for (let times = 0; times < 20; times += 1) {
    changed = false;
    const stands = new Set<string>();
    const found = drawn(call(component, props, "", stands), parts, "", stands);
    for (const [place, { effects }] of instances) {
      if (stands.has(place)) continue;
      instances.delete(place);
      effects.forEach(clean);
    }
    for (const { effects } of instances.values()) {
      for (const effect of effects.values()) {
        if (effect.due === null) continue;
        clean(effect);
        const { due } = effect;
        effect.due = null;
        effect.cleanUp = due();
      }
    }
    if (!changed) return found;
  }
  throw new Error("the component sets a state each time it is drawn");
}

export interface DrivenComponent {
  /** The props of the first element with this name and these props, or null when none stands there now. */
  find(name: string, wanted?: Props): Props | null;
  /** Types into the field with this label. */
  type(label: string, text: string): void;
  /** Presses the button with this text, or sends its form, and answers whether that could be done. */
  press(text: string): "pressed" | "disabled" | "not there";
}

/** Starts a component from nothing. `parts` are the components in it that are drawn too. */
export function drive<P>(component: (props: P) => ReactNode, props: P, ...parts: readonly unknown[]): DrivenComponent {
  instances.forEach(({ effects }) => effects.forEach(clean));
  instances = new Map();
  const look = (name: string, wanted: Props): Drawn | undefined =>
    draw(component as (props: Props) => ReactNode, props as Props, parts).find(
      ({ element }) =>
        nameOf(element) === name && Object.entries(wanted).every(([key, value]) => element.props[key] === value),
    );
  return {
    find: (name, wanted = {}) => look(name, wanted)?.element.props ?? null,
    type(label, text) {
      const field = look("TextField", { label });
      if (field === undefined) throw new Error(`no field "${label}"`);
      (field.element.props.onChange as (event: unknown) => void)({ target: { value: text } });
    },
    press(text) {
      const button = look("Button", { children: text });
      if (button === undefined) return "not there";
      if (button.element.props.disabled === true) return "disabled";
      if (button.element.props.type === "submit") {
        (button.form?.onSubmit as (event: unknown) => void)({ preventDefault: () => undefined });
      } else {
        (button.element.props.onClick as () => void)();
      }
      return "pressed";
    },
  };
}
