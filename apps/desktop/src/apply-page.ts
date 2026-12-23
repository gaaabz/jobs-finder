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
  let count = 0;

  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const clean = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
  const same = (value: string) => clean(value).toLowerCase().replace(/[*✱]/g, '').trim();

  const idOf = (element: Element): string => {
    const known = ids.get(element);
    if (known) return known;
    count += 1;
    const id = `${prefix}-${count}`;
    ids.set(element, id);
    return id;
  };

  const shown = (element: Element): boolean => {
    if (!element.checkVisibility({ visibilityProperty: true })) return false;
    if (element.closest('[aria-hidden="true"], [inert]')) return false;
    const box = element.getBoundingClientRect();
    return box.width > 1 && box.height > 1 && box.right + window.scrollX > 0;
  };

  const SKIPPED =
    'select, textarea, button, script, style, noscript, [role="listbox"], [role="alert"], [role="option"], [class*="error" i], [class*="placeholder" i]';

  const textOf = (root: Element, without: readonly Element[] = []): string => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const parts: string[] = [];
    while (walker.nextNode()) {
      const parent = walker.currentNode.parentElement;
      if (!parent?.checkVisibility()) continue;
      const skipped = parent.closest(SKIPPED);
      if (skipped && root.contains(skipped) && skipped !== root) continue;
      if (without.some((element) => element.contains(parent))) continue;
      parts.push(walker.currentNode.textContent ?? '');
    }
    return clean(parts.join(' '));
  };

  const ownLabels = (element: Element): HTMLElement[] => [
    ...((element as HTMLInputElement).labels ?? []),
  ];

  const nearby = (element: Element, without: readonly Element[]): string => {
    let node = element.parentElement;
    for (let level = 0; node && level < 5; level += 1) {
      const text = textOf(node, without);
      if (text) return text;
      if (node.tagName === 'FORM' || node.tagName === 'BODY') break;
      node = node.parentElement;
    }
    return '';
  };

  const labelOf = (element: HTMLElement): string => {
    const labelled = clean(
      (element.getAttribute('aria-labelledby') ?? '')
        .split(/\s+/)
        .filter(Boolean)
        .map((id) => {
          const target = document.getElementById(id);
          return target ? textOf(target) : '';
        })
        .join(' '),
    );
    return (
      ownLabels(element)
        .map((label) => textOf(label))
        .find(Boolean) ||
      labelled ||
      clean(element.getAttribute('aria-label')) ||
      nearby(element, []) ||
      clean(element.getAttribute('placeholder')) ||
      clean(element.getAttribute('name'))
    );
  };

  const fileLabel = (element: HTMLElement): string => {
    const own = labelOf(element);
    if (!/^(attach|upload|choose|browse|select|drop|file)\b/i.test(own)) return own;
    const group = element.closest('[role="group"], fieldset');
    const heading = group?.getAttribute('aria-labelledby')?.split(/\s+/)[0];
    const named = heading ? document.getElementById(heading) : null;
    if (named) return textOf(named) || clean(named.textContent);
    return [clean(element.getAttribute('name') || element.id), group ? textOf(group) : own].join(
      ' ',
    );
  };

  const optionLabel = (element: HTMLElement): string =>
    ownLabels(element)
      .map((label) => textOf(label))
      .find(Boolean) ||
    clean(element.getAttribute('aria-label')) ||
    clean(element.textContent) ||
    clean((element as HTMLInputElement).value);

  const groupRoot = (elements: readonly HTMLElement[]): HTMLElement | null => {
    let node = elements[0]?.parentElement ?? null;
    while (node && !elements.every((element) => node?.contains(element))) node = node.parentElement;
    return node;
  };

  const groupLabel = (elements: readonly HTMLElement[]): string => {
    const root = groupRoot(elements);
    if (!root) return '';
    const without = elements.flatMap((element) => [element, ...ownLabels(element)]);
    return textOf(root, without) || nearby(root, without);
  };

  const marked = (elements: readonly HTMLElement[], label: string): boolean => {
    if (/[*✱]/.test(label)) return true;
    const group = elements.length > 1 ? groupRoot(elements) : null;
    if (group?.getAttribute('aria-required') === 'true') return true;
    const container = (group ?? elements[0])?.closest(
      'fieldset, li, [class*="field" i], [class*="question" i]',
    );
    const heading = container?.querySelector('label, legend');
    if (heading && /(^|[_\s-])required/i.test(heading.getAttribute('class') ?? '')) return true;
    return elements.some(
      (element) =>
        (element as HTMLInputElement).required === true ||
        element.getAttribute('aria-required') === 'true',
    );
  };

  const isCombo = (element: Element): boolean =>
    element.getAttribute('role') === 'combobox' ||
    element.getAttribute('aria-autocomplete') === 'list';

  const chosenOf = (element: HTMLElement): string => {
    let node = element.parentElement;
    for (let level = 0; node && level < 4; level += 1) {
      const chosen = [
        ...node.querySelectorAll(
          '[class*="single-value" i], [class*="singleValue" i], [class*="multi-value__label" i]',
        ),
      ];
      if (chosen.length > 0) return chosen.map((entry) => clean(entry.textContent)).join('\n');
      node = node.parentElement;
    }
    return clean((element as HTMLInputElement).value);
  };

  const setText = (element: HTMLElement, value: string): void => {
    const owner =
      element instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(owner, 'value')?.set?.call(element, value);
    element.dispatchEvent(new InputEvent('input', { bubbles: true, data: value }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  };

  const mouse = (element: Element, type: string) =>
    element.dispatchEvent(
      new MouseEvent(type, { bubbles: true, cancelable: true, composed: true, button: 0 }),
    );

  const menuOptions = (element: HTMLElement): HTMLElement[] => {
    const listed = (
      element.getAttribute('aria-controls') ??
      element.getAttribute('aria-owns') ??
      ''
    )
      .split(/\s+/)
      .flatMap((id) => {
        const list = id ? document.getElementById(id) : null;
        return list ? [...list.querySelectorAll<HTMLElement>('[role="option"]')] : [];
      });
    if (listed.length > 0) return listed;
    if (element.getAttribute('aria-expanded') === 'false') return [];
    return [...document.querySelectorAll<HTMLElement>('[role="option"]')].filter((option) =>
      option.checkVisibility(),
    );
  };

  const waitOptions = async (element: HTMLElement, ms: number): Promise<HTMLElement[]> => {
    const until = Date.now() + ms;
    for (;;) {
      const options = menuOptions(element);
      if (options.length > 0 || Date.now() > until) return options;
      await pause(80);
    }
  };

  const openMenu = async (element: HTMLElement, ms: number): Promise<HTMLElement[]> => {
    element.focus();
    const already = menuOptions(element);
    if (already.length > 0) return already;
    mouse(element, 'mousedown');
    mouse(element, 'mouseup');
    mouse(element, 'click');
    const options = await waitOptions(element, ms);
    if (options.length > 0) return options;
    element.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', bubbles: true }),
    );
    return waitOptions(element, ms);
  };

  const closeMenu = async (element: HTMLElement): Promise<void> => {
    element.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }),
    );
    element.blur();
    await pause(60);
  };

  const readMenu = async (element: HTMLElement): Promise<string[]> => {
    const known = menus.get(element);
    if (known) return known;
    const options = (await openMenu(element, 350)).map((option) => clean(option.textContent));
    await closeMenu(element);
    const usable = options.filter((option) => option && !/^(no options|loading)/i.test(option));
    menus.set(element, usable);
    return usable;
  };

  const pressed = (element: HTMLElement): boolean =>
    element instanceof HTMLInputElement
      ? element.checked
      : element.getAttribute('aria-checked') === 'true' ||
        element.getAttribute('aria-pressed') === 'true' ||
        /(^|[_\s-])(active|selected)/i.test(element.className);

  const readValue = (entry: Entry): string => {
    const [first] = entry.elements;
    if (!first) return '';
    if (entry.kind === 'choice' || entry.kind === 'choices') {
      if (first instanceof HTMLSelectElement) {
        return [...first.selectedOptions]
          .filter((option) => option.value !== '')
          .map((option) => clean(option.text))
          .join('\n');
      }
      if (isCombo(first)) return chosenOf(first);
      return entry.elements.filter(pressed).map(optionLabel).join('\n');
    }
    if (entry.kind === 'checkbox') return pressed(first) ? 'Yes' : '';
    if (entry.kind === 'lookup') return chosenOf(first);
    if (entry.kind === 'password') return '';
    if (entry.kind === 'file') {
      return [...((first as HTMLInputElement).files ?? [])].map((file) => file.name).join('\n');
    }
    return (first as HTMLInputElement).value;
  };

  const collect = async (): Promise<FormField[]> => {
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

    const controls = [
      ...document.querySelectorAll<HTMLElement>(
        'input, select, textarea, [role="radio"], [role="checkbox"]',
      ),
    ];
    for (const element of controls) {
      if (used.has(element) || (element as HTMLInputElement).disabled) continue;
      const type = element instanceof HTMLInputElement ? element.type : '';
      if (/^(hidden|submit|button|image|reset|search)$/.test(type)) continue;

      if (type === 'file') {
        const wrapper = element.closest('[class*="upload" i], [class*="field" i], li, div');
        if (!shown(element) && !(wrapper && shown(wrapper))) continue;
        add('file', [element], fileLabel(element), []);
        continue;
      }

      const role = element.getAttribute('role');
      const radio = type === 'radio' || role === 'radio';
      if (radio || type === 'checkbox' || role === 'checkbox') {
        const box = element.closest('fieldset, [role="radiogroup"], [role="group"]');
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
          return (
            box !== null && other.closest('fieldset, [role="radiogroup"], [role="group"]') === box
          );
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
          (peer) => shown(peer) || ownLabels(peer).some((label) => shown(label)),
        );
        if (!visible) continue;
        if (!radio && peers.length === 1) add('checkbox', [element], labelOf(element), ['Yes']);
        else add(radio ? 'choice' : 'choices', peers, groupLabel(peers), peers.map(optionLabel));
        continue;
      }

      if (!shown(element)) continue;
      if (element instanceof HTMLSelectElement) {
        const options = [...element.options]
          .filter((option) => option.value !== '' && !option.disabled)
          .map((option) => clean(option.text));
        add(element.multiple ? 'choices' : 'choice', [element], labelOf(element), options);
      } else if (isCombo(element)) {
        const options = await readMenu(element);
        add(options.length > 0 ? 'choice' : 'lookup', [element], labelOf(element), options);
      } else if (type === 'password') add('password', [element], labelOf(element), []);
      else if (element instanceof HTMLTextAreaElement)
        add('textarea', [element], labelOf(element), []);
      else if (!(element as HTMLInputElement).readOnly)
        add('text', [element], labelOf(element), []);
    }
    return fields;
  };

  const settle = async (): Promise<void> => {
    const until = Date.now() + 8_000;
    let last = Date.now();
    const observer = new MutationObserver(() => {
      last = Date.now();
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    while (Date.now() < until) {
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
    options.find((option) => same(option.textContent ?? '') === same(value));

  const fill = async (id: string, value: string): Promise<string> => {
    const entry = get(id);
    const [first] = entry.elements;
    if (!first || entry.kind === 'file' || entry.kind === 'password') return '';
    first.scrollIntoView({ block: 'center' });

    if (entry.kind === 'text' || entry.kind === 'textarea') {
      first.focus();
      setText(first, value);
      first.blur();
    } else if (entry.kind === 'checkbox') {
      if (pressed(first) !== (value === 'Yes')) first.click();
    } else if (first instanceof HTMLSelectElement) {
      const wanted = value.split('\n').map(same);
      for (const option of first.options) {
        const match = option.value !== '' && wanted.includes(same(option.text));
        if (first.multiple) option.selected = match;
        else if (match) {
          first.value = option.value;
          break;
        }
      }
      first.dispatchEvent(new Event('input', { bubbles: true }));
      first.dispatchEvent(new Event('change', { bubbles: true }));
    } else if (entry.kind === 'lookup') {
      first.focus();
      setText(first, value);
      await pause(400);
      const options = await waitOptions(first, 4_000);
      const words = same(value)
        .split(/[\s,]+/)
        .filter(Boolean);
      const match =
        pick(options, value) ??
        options.find((option) => {
          const listed = same(option.textContent ?? '').split(/[\s,]+/);
          return words.every((word) => listed.includes(word));
        });
      if (match) {
        mouse(match, 'mousedown');
        mouse(match, 'mouseup');
        match.click();
        await pause(150);
      } else await closeMenu(first);
    } else if (isCombo(first)) {
      for (const wanted of value.split('\n')) {
        if (chosenOf(first).split('\n').map(same).includes(same(wanted))) continue;
        const match = pick(await openMenu(first, 1_500), wanted);
        if (match) {
          mouse(match, 'mousedown');
          mouse(match, 'mouseup');
          match.click();
          await pause(150);
        } else await closeMenu(first);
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
      const fields = await collect();
      buttons.clear();
      const listed = [
        ...document.querySelectorAll<HTMLElement>(
          'button, input[type="submit"], input[type="button"], [role="button"], a[href]',
        ),
      ].flatMap((element) => {
        const label = clean(
          element instanceof HTMLInputElement
            ? element.value
            : element.innerText || element.getAttribute('aria-label'),
        );
        if (!label || label.length > 80 || !shown(element)) return [];
        if (element.tagName === 'A' && !/apply|application|next|continue|postul|aplic/i.test(label))
          return [];
        const id = idOf(element);
        buttons.set(id, element);
        return [{ id, label }];
      });
      const challenge = [...document.querySelectorAll('iframe')].some((frame) => {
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
        text: (document.body?.innerText ?? '').slice(0, 30_000),
        fields,
        buttons: listed.slice(0, 80),
        frames: [...document.querySelectorAll('iframe')].map((frame) => frame.src).filter(Boolean),
        errors: [
          ...new Set(
            [...document.querySelectorAll<HTMLElement>('[role="alert"], [class*="error" i]')]
              .filter(shown)
              .map((element) => clean(element.innerText).slice(0, 200))
              .filter(Boolean),
          ),
        ].slice(0, 10),
        challenge,
      };
    },
    async attach(id, base64, fileName) {
      const entry = get(id);
      const input = entry.elements[0] as HTMLInputElement;
      const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
      const transfer = new DataTransfer();
      transfer.items.add(new File([bytes], fileName, { type: 'application/pdf' }));
      input.files = transfer.files;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await pause(1_500);
      return fileName;
    },
    glance() {
      const controls = [...document.querySelectorAll<HTMLElement>('a[href], button')].filter(shown);
      const named = (pattern: RegExp) =>
        controls.filter(
          (element) =>
            pattern.test(clean(element.getAttribute('aria-label'))) ||
            pattern.test(clean(element.innerText)),
        );
      const outside = named(/\b(?:apply|solicitar|postular|candidatar)/i).find(
        (element) =>
          element instanceof HTMLAnchorElement &&
          /(?:^|\.)linkedin\.com$/.test(element.hostname) &&
          new URL(element.href).searchParams.has('url'),
      ) as HTMLAnchorElement | undefined;
      return {
        text: (document.body?.innerText ?? '').slice(0, 30_000),
        applyLink: outside?.href ?? null,
        easyApply: named(/^(?:easy apply|solicitud sencilla)\b/i).length > 0,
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
