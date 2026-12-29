import js from "@eslint/js";

export default [
  { ignores: ["coverage/"] },
  js.configs.recommended,
  // tsc finds undefined names, and knows the Workers runtime's globals.
  { rules: { "no-undef": "off" } },
];
