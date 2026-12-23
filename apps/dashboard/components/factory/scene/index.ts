import {
  FactoryScene,
  type FactorySceneCallbacks,
  type FactorySceneOptions,
} from './factory-scene';

export type {
  FactoryLabelCounts,
  FactoryScene,
  FactorySceneCallbacks,
  FactorySceneOptions,
  PackageInfo,
  PackageTarget,
} from './factory-scene';
export type { FactoryStation } from './layout';

/** Browser-only: load this module with a dynamic import inside an effect. */
export function createFactoryScene(
  el: HTMLElement,
  callbacks: FactorySceneCallbacks,
  options: FactorySceneOptions,
): FactoryScene {
  return new FactoryScene(el, callbacks, options);
}
