import base from "@gsp/config/eslint";

export default [...base, { ignores: ["playwright-report/**", "test-results/**"] }];
