import { readFileSync } from "node:fs";
import { transformAsync } from "@babel/core";
import linguiPlugin from "@lingui/babel-plugin-lingui-macro";

const code = readFileSync(new URL("./i18n-worker-sample.ts", import.meta.url), "utf8");

const result = await transformAsync(code, {
  filename: "i18n-worker-sample.ts",
  configFile: false,
  babelrc: false,
  plugins: [
    [
      linguiPlugin,
      {
        linguiConfig: {
          macro: {
            corePackage: ["@lingui/core/macro"],
            jsxPackage: ["@lingui/react/macro"],
          },
          runtimeConfigModule: {
            i18n: ["#localization", "i18n"],
            useLingui: ["#localization", "useLingui"],
          },
        },
      },
    ],
  ],
});
console.log("==== COMPILED ====");
console.log(result.code);
