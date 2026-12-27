export default [
  { ignores: ["dist/**", ".astro/**", "test-results/**"] },
  {
    files: ["**/*.js", "**/*.mjs"],
    rules: {
      "no-unreachable": "error",
      "no-dupe-keys": "error",
      "no-unexpected-multiline": "error",
    },
  },
];
