export declare const CSP_DIRECTIVES: Record<string, string[]>;
export declare function contentSecurityPolicy(directives?: Record<string, string[]>): string;
export declare function isValidCspNonce(nonce: unknown): nonce is string;
export declare function generateCspNonce(): string;
export declare function documentCspDirectives(nonce: string, options?: { turnstile?: boolean }): Record<string, string[]>;
export declare function documentContentSecurityPolicy(nonce: string, options?: { turnstile?: boolean }): string;
export declare const PERMISSIONS_POLICY: string;
export declare const SECURITY_HEADERS: Record<string, string>;
export declare function securityVercelRoutes(): Array<{ src: string; headers: Record<string, string>; continue: true }>;
