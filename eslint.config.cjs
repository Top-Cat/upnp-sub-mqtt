const tseslint = require("typescript-eslint");

module.exports = tseslint.config({
    files: ["src/**/*.ts"],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: {
        parserOptions: {
            projectService: true
        }
    },
    rules: {
        "@typescript-eslint/explicit-function-return-type": [
            "error",
            { "allowHigherOrderFunctions": false }
        ],
        "@typescript-eslint/explicit-module-boundary-types": "error",
        "@typescript-eslint/typedef": ["error", { "parameter": true }],
        "quotes": [2, "single", { "avoidEscape": true }]
    }
});
