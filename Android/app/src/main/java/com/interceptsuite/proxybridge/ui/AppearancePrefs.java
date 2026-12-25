package com.interceptsuite.proxybridge.ui;

import android.content.Context;
import android.content.SharedPreferences;

import androidx.appcompat.app.AppCompatDelegate;
import androidx.core.os.LocaleListCompat;

/** Persists theme mode and maps per-app locale via AppCompatDelegate. */
final class AppearancePrefs {
    private static final String PREFS = "proxybridge_appearance";
    private static final String KEY_THEME = "theme_mode";

    static final int THEME_SYSTEM = 0;
    static final int THEME_LIGHT = 1;
    static final int THEME_DARK = 2;

    static final int LANG_SYSTEM = 0;
    static final int LANG_ZH = 1;
    static final int LANG_EN = 2;

    private AppearancePrefs() {
    }

    static int themeIndex(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        int value = prefs.getInt(KEY_THEME, THEME_SYSTEM);
        if (value < THEME_SYSTEM || value > THEME_DARK) {
            return THEME_SYSTEM;
        }
        return value;
    }

    static void setTheme(Context context, int index) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit()
                .putInt(KEY_THEME, index)
                .apply();
        applyNightMode(index);
    }

    static void applyTheme(Context context) {
        applyNightMode(themeIndex(context));
    }

    private static void applyNightMode(int index) {
        int mode;
        if (index == THEME_LIGHT) {
            mode = AppCompatDelegate.MODE_NIGHT_NO;
        } else if (index == THEME_DARK) {
            mode = AppCompatDelegate.MODE_NIGHT_YES;
        } else {
            mode = AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM;
        }
        AppCompatDelegate.setDefaultNightMode(mode);
    }

    static int languageIndex() {
        LocaleListCompat locales = AppCompatDelegate.getApplicationLocales();
        if (locales.isEmpty()) {
            return LANG_SYSTEM;
        }
        String tags = locales.toLanguageTags().toLowerCase();
        if (tags.startsWith("zh")) {
            return LANG_ZH;
        }
        if (tags.startsWith("en")) {
            return LANG_EN;
        }
        return LANG_SYSTEM;
    }

    static void setLanguage(int index) {
        LocaleListCompat target;
        if (index == LANG_ZH) {
            target = LocaleListCompat.forLanguageTags("zh-CN");
        } else if (index == LANG_EN) {
            target = LocaleListCompat.forLanguageTags("en");
        } else {
            target = LocaleListCompat.getEmptyLocaleList();
        }
        AppCompatDelegate.setApplicationLocales(target);
    }
}
