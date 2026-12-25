package com.interceptsuite.proxybridge.model;

/**
 * Policy applied when a PROXY rule cannot use its target proxy (missing proxy id, no proxies configured,
 * or HTTP proxy selected for UDP traffic). Explicit DIRECT rules are never affected by this policy.
 */
public enum ProxyFallbackPolicy {
    BLOCK,
    DIRECT
}
