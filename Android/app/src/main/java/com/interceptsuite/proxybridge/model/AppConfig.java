package com.interceptsuite.proxybridge.model;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/** Everything the app edits and the tunnel reads. The first proxy is the default one. */
public final class AppConfig {
    public final List<ProxyConfig> proxies = new ArrayList<>();
    public final List<ProxyRule> rules = new ArrayList<>();
    public RuleAction defaultAction = RuleAction.DIRECT;
    /** Policy when a PROXY rule's target proxy is unavailable. Defaults to BLOCK (fail-closed). */
    public ProxyFallbackPolicy proxyFallbackPolicy = ProxyFallbackPolicy.BLOCK;
    public AppMode appMode = AppMode.ALL;
    public final Set<String> packages = new LinkedHashSet<>();

    public ProxyConfig proxy(String id) {
        for (ProxyConfig proxy : proxies) {
            if (proxy.id.equals(id)) {
                return proxy;
            }
        }
        return null;
    }

    /** Keep explicit IDs so the configured fallback policy handles a removed target. */
    public void removeProxy(String id) {
        proxies.removeIf(proxy -> proxy.id.equals(id));
    }

    public ProxyConfig defaultProxy() {
        return proxies.isEmpty() ? null : proxies.get(0);
    }
}
