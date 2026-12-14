/** build.mjs 给冻结的上游组件补充库标识，插件相机另存四元数以恢复视图。 */
import type { Quat } from "./trackball.ts";
import type { SpaceTranslator } from "./SpaceOverlay.tsx";
import "../vendor/upstream/components/GraphUniverse.tsx";
import "../vendor/upstream/graph3d/types.ts";

declare module "../vendor/upstream/components/GraphUniverse.tsx" {
  interface GraphUniverseProps {
    libraryKey?: string;
    spaceT: SpaceTranslator;
  }
}

declare module "../vendor/upstream/graph3d/types.ts" {
  interface CameraState {
    q?: Quat;
  }
}
