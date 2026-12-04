import React from "react";
import { Composition } from "remotion";
import type { EditProps } from "../src/timeline/types";
import { Edit } from "./Edit";

// One generic composition renders any timeline.json; size and length come from the props.
export const Root: React.FC = () => (
  <Composition
    id="Edit"
    component={Edit as unknown as React.FC<Record<string, unknown>>}
    width={1080}
    height={1920}
    fps={30}
    durationInFrames={30}
    defaultProps={{} as unknown as Record<string, unknown>}
    calculateMetadata={({ props }) => {
      const { timeline, scale } = props as unknown as EditProps;
      return {
        fps: timeline.fps,
        width: Math.round((timeline.width * scale) / 2) * 2,
        height: Math.round((timeline.height * scale) / 2) * 2,
        durationInFrames: Math.max(1, Math.ceil((timeline.durationMs / 1000) * timeline.fps)),
      };
    }}
  />
);
