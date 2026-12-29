import babel from "@rolldown/plugin-babel";
import { reactCompilerPreset } from "@vitejs/plugin-react";

/** Builds the components and hooks of the windows with the React Compiler. */
export const reactCompiler = () =>
  babel({
    // Not a glob: `**` does not match a folder that starts with a dot, such as
    // `.worktrees`. The router adds a query to the files that it splits.
    include:
      /[\\/]src[\\/](?:components|hooks|renderer)[\\/].*\.[jt]sx?(?:$|\?)/,
    presets: [reactCompilerPreset()],
  });
