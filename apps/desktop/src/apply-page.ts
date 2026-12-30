/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import type {
  FieldKind,
  FormField,
  PageGlance,
  PageSnapshot,
} from '@jobs-finder/database/apply-browser';

export interface ApplyPage {
  snapshot(): Promise<PageSnapshot>;
  fill(id: string, value: string): Promise<string>;
  attach(id: string, base64: string, fileName: string): Promise<string>;
  press(id: string): null;
  glance(): PageGlance;
}

export function installApplyPage(): ApplyPage {
  interface Entry {
    id: string;
    kind: FieldKind;
    elements: HTMLElement[];
    options: string[];
  }

  const prefix = Math.random().toString(36).slice(2, 8);
  const ids = new WeakMap<Element, string>();
  const entries = new Map<string, Entry>();
  const buttons = new Map<string, HTMLElement>();
  const menus = new WeakMap<Element, string[]>();
  const customLists = new WeakSet<Element>();
  const calendars = new WeakSet<Element>();
  const secrets = new WeakSet<Element>();
  const dropped = new WeakMap<Element, string>();
  const dates = new WeakMap<Element, { shown: string; date: string }>();
  let count = 0;

  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const clean = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
  const same = (value: string) =>
    clean(value).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[*✱]/g, '').trim();

  const idOf = (element: Element): string => {
    const known = ids.get(element);
    if (known) return known;
    count += 1;
    const id = `${prefix}-${count}`;
    ids.set(element, id);
    return id;
  };

  const parentOf = (node: Node): Element | null => {
    const { assignedSlot } = node as Element;
    if (assignedSlot) return assignedSlot;
    if (node.parentElement) return node.parentElement;
    const root = node.getRootNode();
    return node.parentNode === root && root instanceof ShadowRoot ? root.host : null;
  };

  const childrenOf = (node: Node): Node[] => {
    if (node instanceof HTMLSlotElement) {
      const assigned = node.assignedNodes();
      if (assigned.length > 0) return assigned;
    }
    return [...((node as Element).shadowRoot ?? node).childNodes];
  };

  const queryAll = <T extends Element = HTMLElement>(selector: string, root?: Element): T[] => {
    const found: T[] = [];
    const visit = (node: Node): void => {
      for (const child of childrenOf(node)) {
        if (!(child instanceof Element)) continue;
        if (child.matches(selector)) found.push(child as T);
        visit(child);
      }
    };
    visit(root ?? document.documentElement);
    return found;
  };

  const closest = (element: Element, selector: string): Element | null => {
    let node: Element | null = element;
    while (node && !node.matches(selector)) node = parentOf(node);
    return node;
  };

  const holds = (root: Element, element: Element): boolean => {
    let node: Element | null = element;
    while (node && node !== root) node = parentOf(node);
    return node !== null;
  };

  const byId = (element: Element, id: string): HTMLElement | null => {
    let root = element.getRootNode();
    for (;;) {
      const found = (root as Document | ShadowRoot).getElementById?.(id);
      if (found) return found;
      if (!(root instanceof ShadowRoot)) return null;
      root = root.host.getRootNode();
    }
  };

  const shown = (element: Element): boolean => {
    if (!element.checkVisibility({ visibilityProperty: true })) return false;
    if (closest(element, '[aria-hidden="true"], [inert]')) return false;
    const box = element.getBoundingClientRect();
    return box.width > 1 && box.height > 1 && box.right + window.scrollX > 0;
  };

  const onLinkedIn = (): boolean => /(?:^|\.)linkedin\.com$/.test(location.hostname);

  const modal = (): HTMLElement | null =>
    onLinkedIn()
      ? (queryAll('dialog[open], [role="dialog"][aria-modal="true"], .artdeco-modal[role="dialog"]')
          .filter(shown)
          .at(-1) ?? null)
      : null;

  const SKIPPED =
    'select, textarea, button, script, style, noscript, svg, [role="listbox"], [role="alert"], [role="option"], [class*="error" i], [class*="placeholder" i]';

  const rendered = (element: Element): boolean => {
    let node: Element | null = element;
    while (node && getComputedStyle(node).display === 'contents') node = parentOf(node);
    return node?.checkVisibility() ?? false;
  };

  const textOf = (root: Element, without: readonly Element[] = []): string => {
    const parts: string[] = [];
    const visit = (node: Node): void => {
      for (const child of childrenOf(node)) {
        if (child instanceof Text) {
          const parent = parentOf(child);
          if (parent && rendered(parent)) parts.push(child.data);
        } else if (
          child instanceof Element &&
          !child.matches(SKIPPED) &&
          !without.includes(child)
        ) {
          visit(child);
        }
      }
    };
    if (!without.some((element) => holds(element, root))) visit(root);
    return clean(parts.join(' '));
  };

  const wordsOf = (element: HTMLElement): string => clean(element.innerText) || textOf(element);

  const contentOf = (element: Element): string => {
    if (!element.querySelector('svg, style, script')) return clean(element.textContent);
    const copy = element.cloneNode(true) as Element;
    for (const extra of copy.querySelectorAll('svg, style, script')) extra.remove();
    return clean(copy.textContent);
  };

  const optionText = (option: HTMLElement): string => contentOf(option) || textOf(option);

  const pageText = (): string => {
    const inside = queryAll('*').flatMap(({ shadowRoot }) =>
      [...(shadowRoot?.children ?? [])]
        .filter((child): child is HTMLElement => child instanceof HTMLElement && rendered(child))
        .map((child) => child.innerText.trim())
        .filter(Boolean),
    );
    return [document.body?.innerText ?? '', ...inside].join('\n').slice(0, 30_000);
  };

  const ownLabels = (element: Element): HTMLElement[] => [
    ...((element as HTMLInputElement).labels ?? []),
  ];

  const nearby = (element: Element, without: readonly Element[]): string => {
    let node = parentOf(element);
    for (let level = 0; node && level < 5; level += 1) {
      const text = textOf(node, without);
      if (text) return text;
      if (node.tagName === 'FORM' || node.tagName === 'BODY') break;
      node = parentOf(node);
    }
    return '';
  };

  const idsOf = (element: Element | null): string[] =>
    (element?.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean);

  const labelledBy = (element: HTMLElement, without: readonly string[] = []): string =>
    clean(
      idsOf(element)
        .filter((id) => !without.includes(id))
        .map((id) => {
          const target = byId(element, id);
          return target && !holds(element, target) ? textOf(target) : '';
        })
        .join(' '),
    );

  const labelOf = (element: HTMLElement): string =>
    ownLabels(element)
      .map((label) => textOf(label))
      .find(Boolean) ||
    labelledBy(element) ||
    clean(element.getAttribute('aria-label')) ||
    nearby(element, [element]) ||
    clean(element.getAttribute('placeholder')) ||
    clean(element.getAttribute('name'));

  const DROP_ZONE =
    '[class*="dropzone" i], [class*="drop-zone" i], [class*="drop_zone" i], [class*="file-drop" i], [data-role="dropzone"]';

  const sectionOf = (element: HTMLElement): string => {
    const files = element instanceof HTMLInputElement ? 'input[type="file"]' : DROP_ZONE;
    const headings = 'h2, h3, h4, h5, h6, [role="heading"], legend';
    let node = parentOf(element);
    while (node && queryAll(files, node).length === 1) {
      const marks = queryAll(`${files}, ${headings}`, node);
      const heading = marks[marks.indexOf(element) - 1];
      if (heading) return textOf(heading);
      node = parentOf(node);
    }
    return '';
  };

  const GENERIC_FILE =
    /^(?:attach|upload|replace|change|choose|browse|select|drop|drag|file|adjuntar|subir|sube|reemplazar|cambiar|elegir|seleccionar|arrastra)\b/i;

  const fileLabel = (element: HTMLElement): string => {
    const own = labelOf(element);
    if (!GENERIC_FILE.test(own)) return own;
    const labelled = labelledBy(element);
    if (labelled && !GENERIC_FILE.test(labelled)) return labelled;
    const group = closest(element, '[role="group"], fieldset');
    const heading = group?.getAttribute('aria-labelledby')?.split(/\s+/)[0];
    const named = heading ? byId(element, heading) : null;
    if (named) return textOf(named) || clean(named.textContent);
    const name = clean(element.getAttribute('name') || element.id);
    return [group ? '' : sectionOf(element), name, group ? textOf(group) : own]
      .filter(Boolean)
      .join(' ');
  };

  const GROUPS = 'fieldset, [role="radiogroup"], [role="group"]';

  const wrapperOf = (element: HTMLElement): HTMLElement =>
    (closest(element, '[role="radio"], [role="checkbox"]') as HTMLElement | null) ?? element;

  const rowLabels = new WeakMap<Element, string>();
  const rowQuestions = new WeakMap<Element, string>();

  const optionLabel = (element: HTMLElement): string => {
    const wrapper = wrapperOf(element);
    return (
      rowLabels.get(element) ||
      ownLabels(element)
        .map((label) => textOf(label))
        .find(Boolean) ||
      labelledBy(wrapper, idsOf(closest(wrapper, GROUPS))) ||
      clean(wrapper.getAttribute('aria-label') ?? element.getAttribute('aria-label')) ||
      optionText(wrapper) ||
      clean((element as HTMLInputElement).value)
    );
  };

  const groupRoot = (elements: readonly HTMLElement[]): HTMLElement | null => {
    let node = elements[0] ? parentOf(elements[0]) : null;
    while (node) {
      const root = node;
      if (elements.every((element) => holds(root, element))) break;
      node = parentOf(node);
    }
    return node as HTMLElement | null;
  };

  const nameRows = (elements: readonly HTMLElement[]): string => {
    const [first] = elements;
    const known = first && rowQuestions.get(first);
    if (known) return known;
    const labels = new Set(elements.map(optionLabel));
    const [question = ''] = labels;
    if (!first || elements.length < 2 || labels.size > 1) return '';
    const rows = elements.map((element) => {
      let row: Element = element;
      for (;;) {
        const parent = parentOf(row);
        if (!parent || elements.some((other) => other !== element && holds(parent, other))) break;
        row = parent;
      }
      return textOf(row) || (row.nextElementSibling ? textOf(row.nextElementSibling) : '');
    });
    if (rows.includes('') || new Set(rows).size < rows.length) return '';
    elements.forEach((element, index) => {
      rowLabels.set(element, rows[index] ?? '');
    });
    const root = groupRoot(elements);
    const above = root ? `${textOf(root)} ${nearby(root, [root])}` : '';
    const starred = ['*', ' *', '✱', ' ✱'].some((mark) => above.includes(question + mark));
    rowQuestions.set(first, starred ? `${question}*` : question);
    return rowQuestions.get(first) ?? question;
  };

  const groupLabel = (elements: readonly HTMLElement[]): string => {
    const root = groupRoot(elements);
    if (!root) return '';
    const without = elements.flatMap((element) => [element, ...ownLabels(element)]);
    return textOf(root, without) || nearby(root, without);
  };

  const LEVER_JOB_LOCATION = 'select[name="opportunityLocationId"]';

  const marked = (elements: readonly HTMLElement[], label: string): boolean => {
    if (/[*✱]/.test(label) || elements[0]?.matches(LEVER_JOB_LOCATION)) return true;
    const group = elements.length > 1 ? groupRoot(elements) : null;
    if (group?.getAttribute('aria-required') === 'true') return true;
    const start = group ?? elements[0];
    const container =
      start && closest(start, 'fieldset, li, [class*="field" i], [class*="question" i]');
    const [heading] = container ? queryAll('label, legend', container) : [];
    if (heading && /(^|[_\s-])required/i.test(heading.getAttribute('class') ?? '')) return true;
    return elements.some(
      (element) =>
        (element as HTMLInputElement).required === true ||
        element.getAttribute('aria-required') === 'true',
    );
  };

  const isCombo = (element: Element): boolean =>
    customLists.has(element) ||
    element.matches(
      '[role="combobox"], [aria-haspopup="listbox"], [aria-autocomplete="list"], [aria-autocomplete="both"]',
    );

  const isSearch = (element: HTMLElement): boolean =>
    /(?:^|[^a-z])(?:location|city|autocomplete|typeahead|pac-target|ubicaci[oó]n|ciudad)/i.test(
      [
        element.id,
        element.className,
        element.getAttribute('name'),
        element.getAttribute('placeholder'),
        labelOf(element),
      ].join(' '),
    );

  const PARTS = '(dd?|mm?|yyyy|aaaa)';
  const DATE_FORMAT = new RegExp(
    `(?<![a-z/.-])${PARTS}(\\s?[/.-]\\s?)${PARTS}(?:\\2${PARTS})?(?![a-z])`,
    'i',
  );

  const isSecret = (element: HTMLElement): boolean => {
    if (!(element instanceof HTMLInputElement)) return false;
    const named = [element.autocomplete, element.name, element.id].join(' ');
    if (
      element.type === 'password' ||
      (element.type === 'text' && /passw(?:or)?d|passcode|contrase[nñ]a|senha/i.test(named))
    )
      secrets.add(element);
    return secrets.has(element);
  };

  const dateFormat = (element: HTMLElement): string | null => {
    const { type } = element as HTMLInputElement;
    if (type === 'date') return 'yyyy-mm-dd';
    if (type === 'month') return 'yyyy-mm';
    if (type !== 'text' && type !== 'tel') return null;
    for (const text of [element.getAttribute('placeholder') ?? '', labelOf(element)]) {
      const format = DATE_FORMAT.exec(text)?.[0].toLowerCase().replace('aaaa', 'yyyy');
      if (format && /m/.test(format) && /yyyy/.test(format)) return format;
    }
    return null;
  };

  const writeDate = (element: HTMLElement, value: string): void => {
    const [, year, month, day] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) ?? [];
    const format = dateFormat(element);
    if (!year || !month || !day || !format) return;
    const parsed = new Date(`${value}T00:00:00Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) return;
    const shown = format.replace(/yyyy|mm?|dd?/g, (part) => {
      if (part === 'yyyy') return year;
      const number = part.startsWith('m') ? month : day;
      return part.length === 2 ? number : String(Number(number));
    });
    setText(element, shown);
    dates.set(element, { shown, date: value });
  };

  const readDate = (element: HTMLElement): string => {
    const shown = (element as HTMLInputElement).value;
    const wrote = dates.get(element);
    if (wrote?.shown === shown) return wrote.date;
    const parts = dateFormat(element)?.match(/yyyy|mm?|dd?/g) ?? [];
    const numbers = shown.match(/\d+/g) ?? [];
    if (parts.length === 0 || numbers.length !== parts.length) return shown;
    const part = (letter: string) =>
      (numbers[parts.findIndex((entry) => entry.startsWith(letter))] ?? '1').padStart(2, '0');
    return `${part('y')}-${part('m')}-${part('d')}`;
  };

  const isPlaceholder = (option: HTMLOptionElement): boolean =>
    option.value === '' ||
    /^(?:select an option|seleccionar? una opci[oó]n|selecionar? (?:uma )?op[cç][aã]o)$/i.test(
      clean(option.text),
    );

  const RESUME = /\.(?:pdf|docx?)\b/i;

  const chosenResume = (): string => {
    const box = modal();
    const chosen = box
      ? queryAll<HTMLInputElement>('input[type="radio"]', box).find(
          (radio) => radio.checked && RESUME.test(optionLabel(radio)),
        )
      : undefined;
    return chosen ? optionLabel(chosen) : '';
  };

  const chosenOf = (element: HTMLElement): string => {
    if (!(element instanceof HTMLInputElement)) {
      const text = wordsOf(element);
      const known = menus.get(element)?.some((option) => same(option).includes(same(text)));
      return known ? text : '';
    }
    if (customLists.has(element) || !isCombo(element)) return clean(element.value);
    let node = parentOf(element);
    for (let level = 0; node && level < 4; level += 1) {
      const chosen = queryAll(
        '[class*="single-value" i], [class*="singleValue" i], [class*="multi-value__label" i]',
        node,
      );
      if (chosen.length > 0) return chosen.map(optionText).join('\n');
      node = parentOf(node);
    }
    return clean((element as HTMLInputElement).value);
  };

  const setText = (element: HTMLElement, value: string): void => {
    const owner =
      element instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(owner, 'value')?.set?.call(element, value);
    element.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, data: value }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  };

  const mouse = (element: Element, type: string) =>
    element.dispatchEvent(
      new MouseEvent(type, { bubbles: true, cancelable: true, composed: true, button: 0 }),
    );

  const menuOptions = (element: HTMLElement): HTMLElement[] => {
    const lists = (element.getAttribute('aria-controls') ?? element.getAttribute('aria-owns') ?? '')
      .split(/\s+/)
      .flatMap((id) => {
        const list = id ? byId(element, id) : null;
        return list ? [list] : [];
      });
    const listed = lists.flatMap((list) => queryAll('[role="option"]', list));
    if (listed.some(optionText)) return listed;
    if (lists.some((list) => list.matches('[role="listbox"]') && list.checkVisibility())) return [];
    if (element.getAttribute('aria-expanded') === 'false') return [];
    return queryAll('[role="option"]').filter((option) => option.checkVisibility());
  };

  const waitOptions = async (element: HTMLElement, ms: number): Promise<HTMLElement[]> => {
    const until = Date.now() + ms;
    for (;;) {
      const options = menuOptions(element);
      if (options.length > 0 || Date.now() > until) return options;
      await pause(80);
    }
  };

  const visible = (): HTMLElement[] =>
    queryAll('*').filter(
      (element) =>
        element instanceof HTMLElement && element.checkVisibility({ visibilityProperty: true }),
    );

  const rowsOf = (popped: readonly HTMLElement[]): HTMLElement[] => {
    const groups = new Map<Element | null, HTMLElement[]>();
    for (const element of popped) {
      const text = optionText(element);
      if (!text || text.length > 200) continue;
      const parent = parentOf(element);
      const group = groups.get(parent) ?? [];
      if (group[0] && group[0].tagName !== element.tagName) continue;
      groups.set(parent, [...group, element]);
    }
    let rows: HTMLElement[] = [];
    for (const group of groups.values()) if (group.length > rows.length) rows = group;
    return rows.length >= 2 ? rows : [];
  };

  const clickOn = (element: Element): void => {
    mouse(element, 'mousedown');
    if (element instanceof HTMLElement && customLists.has(element)) element.focus();
    mouse(element, 'mouseup');
    mouse(element, 'click');
  };

  const openRows = async (element: HTMLElement): Promise<HTMLElement[]> => {
    const before = new Set(visible());
    clickOn(element);
    const until = Date.now() + 800;
    while (Date.now() < until) {
      await pause(80);
      const popped = visible().filter((entry) => !before.has(entry));
      const days = popped.filter((entry) => /^\d{1,2}$/.test(optionText(entry)));
      if (days.length >= 28) {
        calendars.add(element);
        return days;
      }
      const rows = rowsOf(popped);
      if (rows.length > 0) return rows;
    }
    return [];
  };

  const pressEscape = (target: HTMLElement) =>
    !modal() &&
    target.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        code: 'Escape',
        bubbles: true,
        composed: true,
      }),
    );

  const closeRows = async (element: HTMLElement, rows: readonly HTMLElement[]): Promise<void> => {
    const open = () => rows.some((row) => row.isConnected && row.checkVisibility());
    for (const target of [element, document.body]) {
      if (!open()) break;
      clickOn(target);
      await pause(250);
    }
    if (open()) pressEscape(element);
    element.blur();
  };

  const openMenu = async (element: HTMLElement, ms: number): Promise<HTMLElement[]> => {
    if (customLists.has(element)) return openRows(element);
    element.focus();
    const already = menuOptions(element);
    if (already.length > 0) return already;
    mouse(element, 'mousedown');
    mouse(element, 'mouseup');
    mouse(element, 'click');
    const options = await waitOptions(element, ms);
    if (options.length > 0) return options;
    element.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'ArrowDown',
        code: 'ArrowDown',
        bubbles: true,
        composed: true,
      }),
    );
    return waitOptions(element, ms);
  };

  const closeMenu = async (element: HTMLElement): Promise<void> => {
    pressEscape(element);
    if (!(element instanceof HTMLInputElement)) {
      await pause(60);
      const [left] = menuOptions(element);
      if (left) pressEscape(left);
    }
    element.blur();
    await pause(60);
  };

  const readMenu = async (element: HTMLElement): Promise<string[]> => {
    const known = menus.get(element);
    if (known) return known;
    const listed = await openMenu(element, 350);
    const options = listed.map(optionText);
    if (customLists.has(element)) await closeRows(element, listed);
    else await closeMenu(element);
    const usable = options.filter(
      (option) => !calendars.has(element) && option && !/^(no options|loading)/i.test(option),
    );
    menus.set(element, usable);
    return usable;
  };

  const pressed = (element: HTMLElement): boolean =>
    element instanceof HTMLInputElement
      ? element.checked || wrapperOf(element).getAttribute('aria-checked') === 'true'
      : element.getAttribute('aria-checked') === 'true' ||
        element.getAttribute('aria-pressed') === 'true' ||
        /(^|[_\s-])(active|selected)/i.test(element.className);

  const readValue = (entry: Entry): string => {
    const [first] = entry.elements;
    if (!first) return '';
    if (entry.kind === 'choice' || entry.kind === 'choices') {
      if (first instanceof HTMLSelectElement) {
        return [...first.selectedOptions]
          .filter((option) => !isPlaceholder(option))
          .map((option) => clean(option.text))
          .join('\n');
      }
      if (isCombo(first)) return chosenOf(first);
      return entry.elements.filter(pressed).map(optionLabel).join('\n');
    }
    if (entry.kind === 'checkbox') return pressed(first) ? 'Yes' : '';
    if (entry.kind === 'lookup') return chosenOf(first);
    if (entry.kind === 'password') return '';
    if (entry.kind === 'date') return readDate(first);
    if (entry.kind === 'file') {
      if (modal()) return chosenResume();
      if (!(first instanceof HTMLInputElement)) return dropped.get(first) ?? '';
      return [...(first.files ?? [])].map((file) => file.name).join('\n');
    }
    return (first as HTMLInputElement).value;
  };

  const SELECT_WIDGET = '.select2-container, .chosen-container, .bootstrap-select, .nice-select';

  const widgetOf = (select: HTMLElement): Element | null =>
    [select.nextElementSibling, select.previousElementSibling, closest(select, '.bootstrap-select')]
      .filter((element) => element !== null)
      .find((element) => element.matches(SELECT_WIDGET) && shown(element)) ?? null;

  const looksLikeList = (element: HTMLElement): boolean => {
    if (modal()) return false;
    if (element instanceof HTMLInputElement) return element.readOnly;
    if (!element.matches('form [tabindex="0"], form button[type="button"]')) return false;
    if (!/select(?!ed|able|ion)|dropdown/i.test(element.getAttribute('class') ?? '')) return false;
    const parent = parentOf(element);
    return (
      !element.matches('[role]:not([role="button"]), a, fieldset') &&
      parent !== null &&
      queryAll('input[type="file"]', parent).length === 0
    );
  };

  const wrapsAnother = (element: HTMLElement): boolean => {
    if (element instanceof HTMLInputElement) return false;
    if (queryAll('input, select, textarea', element).some(shown)) return true;
    const parent = parentOf(element);
    if (!wordsOf(element)) {
      let near = parent;
      for (let level = 0; near && level < 3; level += 1) {
        if (queryAll('input[type="tel"]', near).length > 0) return true;
        near = parentOf(near);
      }
    }
    return parent !== null && queryAll('input', parent).some((input) => isCombo(input));
  };

  const collect = async (scope?: HTMLElement): Promise<FormField[]> => {
    entries.clear();
    const used = new Set<Element>();
    const fields: FormField[] = [];

    const add = (kind: FieldKind, elements: HTMLElement[], label: string, options: string[]) => {
      const [first] = elements;
      if (!first) return;
      for (const element of elements) used.add(element);
      const entry: Entry = { id: idOf(first), kind, elements, options };
      entries.set(entry.id, entry);
      fields.push({
        id: entry.id,
        kind,
        label: clean(label).slice(0, 600),
        required: marked(elements, label),
        options,
        value: readValue(entry),
      });
    };

    const controls = queryAll(
      'input, select, textarea, [role="combobox"], [aria-haspopup="listbox"], [role="radio"], [role="checkbox"], [tabindex="0"], button[type="button"]',
      scope,
    ).filter(
      (element) =>
        !element.matches('[role="radio"], [role="checkbox"]') ||
        queryAll('input[type="radio"], input[type="checkbox"]', element).length === 0,
    );
    for (const element of controls) {
      if (used.has(element) || (element as HTMLInputElement).disabled) continue;
      if (
        !element.matches('input, select, textarea, [role="radio"], [role="checkbox"]') &&
        (!(isCombo(element) || looksLikeList(element)) ||
          closest(element, 'header, nav, footer') ||
          wrapsAnother(element) ||
          [...used].some((other) => holds(other, element)))
      )
        continue;
      const type = element instanceof HTMLInputElement ? element.type : '';
      if (/^(hidden|submit|button|image|reset|search)$/.test(type)) continue;

      if (type === 'file') {
        const wrapper = closest(element, '[class*="upload" i], [class*="field" i], li, div');
        if (!shown(element) && !(wrapper && shown(wrapper))) continue;
        add('file', [element], fileLabel(element), []);
        continue;
      }

      const role = element.getAttribute('role');
      const radio = type === 'radio' || role === 'radio';
      if (radio || type === 'checkbox' || role === 'checkbox') {
        if (scope && radio && RESUME.test(optionLabel(element))) continue;
        const box = closest(element, GROUPS);
        const name = (element as HTMLInputElement).name;
        const peers = controls.filter((other) => {
          if (used.has(other)) return false;
          const alike = radio
            ? (other as HTMLInputElement).type === 'radio' || other.getAttribute('role') === 'radio'
            : (other as HTMLInputElement).type === 'checkbox' ||
              other.getAttribute('role') === 'checkbox';
          if (!alike) return false;
          if (other === element) return true;
          if (name && (other as HTMLInputElement).name === name) return true;
          return box !== null && closest(other, GROUPS) === box;
        });

        const pair = element.parentElement;
        const toggles =
          !radio && !shown(element) && pair
            ? [...pair.querySelectorAll<HTMLElement>(':scope > button')]
            : [];
        if (toggles.length >= 2) {
          used.add(element);
          add('choice', toggles, groupLabel(toggles), toggles.map(optionLabel));
          continue;
        }
        const visible = peers.some(
          (peer) => shown(wrapperOf(peer)) || ownLabels(peer).some((label) => shown(label)),
        );
        if (!visible) continue;
        if (!radio && peers.length === 1) add('checkbox', [element], labelOf(element), ['Yes']);
        else {
          const label = nameRows(peers) || groupLabel(peers);
          add(radio ? 'choice' : 'choices', peers, label, peers.map(optionLabel));
        }
        continue;
      }

      const widget = element instanceof HTMLSelectElement ? widgetOf(element) : null;
      if (!shown(element) && !widget) continue;
      if (element instanceof HTMLSelectElement) {
        const options = [...element.options]
          .filter((option) => !isPlaceholder(option) && !option.disabled)
          .map((option) => clean(option.text));
        if (widget && options.length === 0) continue;
        if (widget) for (const other of controls) if (holds(widget, other)) used.add(other);
        add(element.multiple ? 'choices' : 'choice', [element], labelOf(element), options);
      } else if (dateFormat(element)) {
        add('date', [element], labelOf(element), []);
      } else if (isCombo(element) || looksLikeList(element)) {
        if (!isCombo(element)) customLists.add(element);
        const options = await readMenu(element);
        if (calendars.has(element) && element instanceof HTMLInputElement) {
          add('date', [element], labelOf(element), []);
          continue;
        }
        if (
          options.length === 0 &&
          (customLists.has(element) || !(element instanceof HTMLInputElement))
        )
          continue;
        add(options.length > 0 ? 'choice' : 'lookup', [element], labelOf(element), options);
      } else if (isSecret(element)) add('password', [element], labelOf(element), []);
      else if (element instanceof HTMLTextAreaElement)
        add('textarea', [element], labelOf(element), []);
      else add(isSearch(element) ? 'lookup' : 'text', [element], labelOf(element), []);
    }
    if (scope) {
      const upload = queryAll('button', scope).find((button) =>
        /^(?:upload|subir|cargar|adjuntar|carregar|enviar) .*(?:resume|cv|curr[ií]cul)/i.test(
          wordsOf(button),
        ),
      );
      if (upload && !fields.some(({ kind }) => kind === 'file'))
        add('file', [upload], wordsOf(upload), []);
    } else if (queryAll('input[type="file"]').length === 0) {
      const zones = queryAll(DROP_ZONE).filter(shown);
      for (const zone of zones)
        if (!zones.some((other) => other !== zone && holds(zone, other)))
          add('file', [zone], [sectionOf(zone), textOf(zone)].filter(Boolean).join(' '), []);
    }
    return fields;
  };

  const formOf = (id: string): Element | null => {
    const [first] = entries.get(id)?.elements ?? [];
    return first ? closest(first, 'form') : null;
  };

  const withoutAlerts = (fields: FormField[]): FormField[] => {
    const main = new Set(
      fields.filter(({ kind }) => kind === 'file').map(({ id }) => formOf(id) ?? null),
    );
    if (main.size === 0 || main.has(null)) return fields;
    return fields.filter(({ id }) => {
      const form = formOf(id);
      if (!form || main.has(form)) return true;
      const own = fields.filter((other) => formOf(other.id) === form);
      return own.length > 2 || !own.some(({ label }) => /e-?mail|correo/i.test(label));
    });
  };

  const settle = async (): Promise<void> => {
    const until = Date.now() + 8_000;
    let last = Date.now();
    const observer = new MutationObserver(() => {
      last = Date.now();
    });
    const watched = new Set<Node>();
    while (Date.now() < until) {
      const shadows = queryAll('*').flatMap(({ shadowRoot }) => shadowRoot ?? []);
      for (const root of [document.documentElement, ...shadows]) {
        if (watched.has(root)) continue;
        watched.add(root);
        observer.observe(root, { childList: true, subtree: true });
        last = Date.now();
      }
      if (document.readyState === 'complete' && Date.now() - last > 500) break;
      await pause(100);
    }
    observer.disconnect();
  };

  const get = (id: string): Entry => {
    const entry = entries.get(id);
    if (!entry?.elements[0]?.isConnected) throw new Error('This field is no longer on the page');
    return entry;
  };

  const pick = (options: readonly HTMLElement[], value: string): HTMLElement | undefined =>
    options.find((option) => same(optionText(option)) === same(value));

  const fill = async (id: string, value: string): Promise<string> => {
    const entry = get(id);
    const [first] = entry.elements;
    if (!first || entry.kind === 'file' || entry.kind === 'password') return '';
    first.scrollIntoView({ block: 'center' });

    if (entry.kind === 'text' || entry.kind === 'textarea') {
      first.focus();
      setText(first, value);
      first.blur();
    } else if (entry.kind === 'date') {
      first.focus();
      writeDate(first, value);
      first.blur();
    } else if (entry.kind === 'checkbox') {
      if (pressed(first) !== (value === 'Yes')) first.click();
    } else if (first instanceof HTMLSelectElement) {
      const wanted = value.split('\n').map(same);
      for (const option of first.options) {
        const match = !isPlaceholder(option) && wanted.includes(same(option.text));
        if (first.multiple) option.selected = match;
        else if (match) {
          first.value = option.value;
          break;
        }
      }
      first.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      first.dispatchEvent(new Event('change', { bubbles: true }));
      first.dispatchEvent(new Event('chosen:updated', { bubbles: true }));
    } else if (entry.kind === 'lookup') {
      const before = new Set(visible());
      first.focus();
      setText(first, value);
      first.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Unidentified', bubbles: true, composed: true }),
      );
      await pause(400);
      const words = same(value)
        .split(/[\s,]+/)
        .filter(Boolean);
      const find = (options: readonly HTMLElement[]) =>
        pick(options, value) ??
        options.find((option) => {
          const listed = same(optionText(option)).split(/[\s,]+/);
          return words.every((word) => listed.includes(word));
        });
      let match: HTMLElement | undefined;
      if (isCombo(first)) match = find(await waitOptions(first, 4_000));
      else {
        const until = Date.now() + 2_500;
        while (!match && Date.now() < until) {
          const popped = visible()
            .filter((element) => !before.has(element))
            .reverse();
          match = find(
            popped.sort((one, other) => optionText(one).length - optionText(other).length),
          );
          if (!match) await pause(80);
        }
      }
      if (match) {
        mouse(match, 'mousedown');
        mouse(match, 'mouseup');
        match.click();
        await pause(150);
      } else if (isCombo(first)) await closeMenu(first);
      else first.blur();
    } else if (isCombo(first)) {
      for (const wanted of value.split('\n')) {
        if (chosenOf(first).split('\n').map(same).includes(same(wanted))) continue;
        const listed = await openMenu(first, 1_500);
        const match = pick(listed, wanted);
        if (match) {
          mouse(match, 'mousedown');
          mouse(match, 'mouseup');
          match.click();
          await pause(150);
        } else if (customLists.has(first)) await closeRows(first, listed);
        else await closeMenu(first);
      }
    } else {
      const wanted = value.split('\n').map(same);
      for (const element of entry.elements) {
        const on = wanted.includes(same(optionLabel(element)));
        if (entry.kind === 'choice' ? on && !pressed(element) : on !== pressed(element)) {
          element.click();
          await pause(30);
        }
      }
    }
    await pause(60);
    return readValue(entry);
  };

  return {
    fill,
    async snapshot() {
      await settle();
      const box = modal() ?? undefined;
      const posting = !box && onLinkedIn() && location.pathname.startsWith('/jobs/');
      const fields = posting ? [] : withoutAlerts(await collect(box));
      buttons.clear();
      const forms = new Set(fields.flatMap(({ id }) => formOf(id) ?? []));
      const listed = queryAll(
        'button, input[type="submit"], input[type="button"], [role="button"], a[href]',
        box,
      ).flatMap((element) => {
        const label = clean(
          element instanceof HTMLInputElement
            ? element.value
            : wordsOf(element) || element.getAttribute('aria-label'),
        );
        if (!label || label.length > 80 || !shown(element)) return [];
        if (
          element instanceof HTMLAnchorElement &&
          !/apply|application|next|continue|interest|postul|aplic|interes|inscri|candidat/i.test(
            label,
          ) &&
          !/\/(?:apply|application|oneclick-ui)(?:\/|$)/i.test(element.pathname)
        )
          return [];
        const id = idOf(element);
        buttons.set(id, element);
        const { form, disabled } = element as HTMLButtonElement;
        const owner = form ?? closest(element, 'form');
        return [{ id, label, disabled, inForm: owner !== null && forms.has(owner) }];
      });
      const usable = listed
        .filter(
          ({ label, disabled }) =>
            !disabled || !listed.some((other) => !other.disabled && other.label === label),
        )
        .map(({ id, label, inForm }) => (inForm ? { id, label, inForm } : { id, label }));
      const frames = queryAll<HTMLIFrameElement>('iframe');
      const challenge = frames.some((frame) => {
        const box = frame.getBoundingClientRect();
        if (frame.closest('.grecaptcha-badge') || box.width < 200 || box.height < 60) return false;
        return (
          /recaptcha|hcaptcha|challenges\.cloudflare|arkoselabs/.test(frame.src) &&
          frame.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
          box.top > -1_000
        );
      });
      return {
        url: location.href,
        title: document.title,
        text: box ? box.innerText : pageText(),
        fields,
        buttons: box ? usable.slice(-80) : usable.slice(0, 80),
        frames: frames.map((frame) => frame.src).filter(Boolean),
        errors: [
          ...new Set(
            queryAll('[role="alert"], [class*="error" i]', box)
              .filter(shown)
              .map((element) => wordsOf(element).slice(0, 200))
              .filter(Boolean),
          ),
        ].slice(0, 10),
        challenge,
        ...(box ? { modal: true } : {}),
      };
    },
    async attach(id, base64, fileName) {
      const entry = get(id);
      const box = modal();
      let input = entry.elements[0] as HTMLElement;
      if (box && !(input instanceof HTMLInputElement)) {
        input.click();
        await pause(800);
        input =
          queryAll<HTMLInputElement>('input[type="file"]', modal() ?? undefined)[0] ??
          queryAll<HTMLInputElement>('input[type="file"]')[0] ??
          input;
        if (!(input instanceof HTMLInputElement)) return '';
      }
      const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
      const transfer = new DataTransfer();
      transfer.items.add(new File([bytes], fileName, { type: 'application/pdf' }));
      if (input instanceof HTMLInputElement) {
        input.files = transfer.files;
        input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      } else {
        for (const type of ['dragenter', 'dragover', 'drop'])
          input.dispatchEvent(
            new DragEvent(type, {
              bubbles: true,
              cancelable: true,
              composed: true,
              dataTransfer: transfer,
            }),
          );
        dropped.set(input, fileName);
      }
      await pause(1_500);
      if (!box) return fileName;
      const until = Date.now() + 25_000;
      while (!chosenResume().includes(fileName) && Date.now() < until) await pause(200);
      return chosenResume().includes(fileName) ? fileName : '';
    },
    glance() {
      const controls = queryAll('a[href], button').filter(shown);
      const named = (pattern: RegExp) =>
        controls.filter(
          (element) =>
            pattern.test(clean(element.getAttribute('aria-label'))) ||
            pattern.test(wordsOf(element)),
        );
      const outside = named(/\b(?:apply|solicitar|postular|candidatar)/i).find(
        (element) =>
          element instanceof HTMLAnchorElement &&
          /(?:^|\.)linkedin\.com$/.test(element.hostname) &&
          new URL(element.href).searchParams.has('url'),
      ) as HTMLAnchorElement | undefined;
      return {
        text: `${modal()?.innerText ?? ''}\n${pageText()}`,
        applyLink: outside?.href ?? null,
        easyApply:
          onLinkedIn() &&
          named(
            /^(?:(?:easy apply|solicitud sencilla|candidatura simplificada)\b|(?:continue|continuar)(?: applying)?$)/i,
          ).length > 0,
        values: Object.fromEntries(
          [...entries.values()]
            .filter((entry) => entry.elements[0]?.isConnected)
            .map((entry) => [entry.id, readValue(entry)]),
        ),
      };
    },
    press(id) {
      const button = buttons.get(id);
      if (!button?.isConnected) throw new Error('This button is no longer on the page');
      button.scrollIntoView({ block: 'center' });
      button.click();
      return null;
    },
  };
}
