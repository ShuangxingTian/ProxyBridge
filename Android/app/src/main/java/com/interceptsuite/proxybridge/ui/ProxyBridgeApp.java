package com.interceptsuite.proxybridge.ui;

import android.app.Application;

public final class ProxyBridgeApp extends Application {
    @Override
    public void onCreate() {
        super.onCreate();
        // Apply saved light/dark/system theme; intentionally skip DynamicColors so the warm palette stays consistent.
        AppearancePrefs.applyTheme(this);
    }
}
