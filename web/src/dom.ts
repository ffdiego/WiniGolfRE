type Child = Node | string | null | false;
type Props = Record<string, unknown>;

/** Small element factory. Text always goes in as text, so names can never inject markup. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) element.addEventListener(key.slice(2), value as EventListener);
    else if (key === 'ball') element.style.setProperty('--ball', value as string);
    else if (key in element && key !== 'list') (element as unknown as Props)[key] = value;
    else element.setAttribute(key, value === true ? '' : String(value));
  }
  element.append(...children.filter((c): c is Node | string => c !== null && c !== false));
  return element;
}
export const $ = <T extends Element>(selector: string) => document.querySelector<T>(selector)!;
