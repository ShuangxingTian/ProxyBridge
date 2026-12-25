package com.interceptsuite.proxybridge.ui;

import com.interceptsuite.proxybridge.model.ProxyKind;

import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;

/** Parses proxy URLs such as socks5://user:pass@host:1080, http://host:8080, or bare host:port. */
final class ProxyUrlParser {
    static final class Parsed {
        final ProxyKind kind;
        final String host;
        final int port;
        final String username;
        final String password;

        Parsed(ProxyKind kind, String host, int port, String username, String password) {
            this.kind = kind;
            this.host = host;
            this.port = port;
            this.username = username;
            this.password = password;
        }
    }

    private ProxyUrlParser() {
    }

    static Parsed parse(String raw) {
        if (raw == null) {
            return null;
        }
        String trimmed = raw.trim();
        if (trimmed.isEmpty()) {
            return null;
        }

        ProxyKind kind;
        int defaultPort;
        String rest;

        int schemeSep = trimmed.indexOf("://");
        if (schemeSep >= 0) {
            String scheme = trimmed.substring(0, schemeSep).toLowerCase();
            if ("socks5".equals(scheme) || "socks5h".equals(scheme) || "socks".equals(scheme)) {
                kind = ProxyKind.SOCKS5;
                defaultPort = 1080;
            } else if ("http".equals(scheme) || "https".equals(scheme)) {
                kind = ProxyKind.HTTP;
                defaultPort = 8080;
            } else {
                return null;
            }
            rest = trimmed.substring(schemeSep + 3);
        } else {
            kind = ProxyKind.SOCKS5;
            defaultPort = 1080;
            rest = trimmed;
        }

        int slash = rest.indexOf('/');
        String authority = slash >= 0 ? rest.substring(0, slash) : rest;
        int query = authority.indexOf('?');
        if (query >= 0) {
            authority = authority.substring(0, query);
        }
        int hash = authority.indexOf('#');
        if (hash >= 0) {
            authority = authority.substring(0, hash);
        }
        if (authority.isEmpty()) {
            return null;
        }

        String username = "";
        String password = "";
        String hostPort = authority;

        int at = authority.lastIndexOf('@');
        if (at >= 0) {
            String userInfo = authority.substring(0, at);
            hostPort = authority.substring(at + 1);
            int colon = userInfo.indexOf(':');
            if (colon >= 0) {
                username = decode(userInfo.substring(0, colon));
                password = decode(userInfo.substring(colon + 1));
            } else {
                username = decode(userInfo);
            }
        }

        String host;
        int port;

        if (hostPort.startsWith("[")) {
            int close = hostPort.indexOf(']');
            if (close <= 1) {
                return null;
            }
            host = hostPort.substring(1, close);
            String after = hostPort.substring(close + 1);
            if (after.isEmpty()) {
                port = defaultPort;
            } else if (after.startsWith(":")) {
                port = parsePort(after.substring(1));
            } else {
                return null;
            }
        } else {
            int colon = hostPort.lastIndexOf(':');
            if (colon >= 0) {
                host = hostPort.substring(0, colon);
                port = parsePort(hostPort.substring(colon + 1));
            } else {
                host = hostPort;
                port = defaultPort;
            }
        }

        host = host.trim();
        if (host.isEmpty() || port < 1 || port > 65535) {
            return null;
        }
        return new Parsed(kind, host, port, username, password);
    }

    private static int parsePort(String value) {
        try {
            return Integer.parseInt(value.trim());
        } catch (NumberFormatException e) {
            return -1;
        }
    }

    private static String decode(String value) {
        try {
            return URLDecoder.decode(value, StandardCharsets.UTF_8.name());
        } catch (Exception e) {
            return value;
        }
    }
}
