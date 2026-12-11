import { cache } from "./cache";
import { attach, detach, destroyDOM, init } from "./dom";
import {
  disposeEngines,
  events,
  getCapabilities,
  getStats,
  preload,
  prepareTransition,
  registerEngine,
} from "./engine";
import { createAnimation, createSprite } from "./animation";
import { createStateMap } from "./state-map";

export const SmoothFrame = {
  init,
  attach,
  detach,
  preload,
  prepareTransition,
  createAnimation,
  createSprite,
  createStateMap,
  registerEngine,
  getCapabilities,
  getStats,
  cache,
  events,
  destroy() {
    destroyDOM();
    disposeEngines();
  },
};
export type * from "./types";
export type { InitOptions } from "./dom";
export type { AnimationOptions, SpriteOptions } from "./animation";
export type { StateMapOptions } from "./state-map";
export { readVector } from "./motion";
