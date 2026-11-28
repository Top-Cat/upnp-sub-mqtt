import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        coverage: {
            provider: 'v8',
            include: ['src/**/*.ts'],
            exclude: ['src/app.ts'],
            reporter: ['text', 'json-summary', 'lcov', 'html'],
            thresholds: {
                statements: 50,
                branches: 80,
                functions: 50,
                lines: 50,
                perFile: true
            }
        }
    }
});
