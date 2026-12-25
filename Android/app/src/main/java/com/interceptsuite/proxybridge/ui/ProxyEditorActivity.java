package com.interceptsuite.proxybridge.ui;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.res.ColorStateList;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.TextView;
import android.widget.Toast;

import androidx.core.content.ContextCompat;
import androidx.core.view.ViewCompat;

import com.google.android.material.button.MaterialButtonToggleGroup;
import com.google.android.material.materialswitch.MaterialSwitch;
import com.interceptsuite.proxybridge.R;
import com.interceptsuite.proxybridge.data.ConfigStore;
import com.interceptsuite.proxybridge.model.AppConfig;
import com.interceptsuite.proxybridge.model.ProxyConfig;
import com.interceptsuite.proxybridge.model.ProxyKind;

public final class ProxyEditorActivity extends EditorActivity {
    private ProxyConfig proxy;
    private EditText smartUrl;
    private TextView smartUrlStatus;
    private EditText name;
    private EditText host;
    private EditText port;
    private EditText username;
    private EditText password;
    private MaterialSwitch sendHostname;
    private MaterialButtonToggleGroup kindGroup;
    private int[] kindButtonIds;
    private Button testButton;
    private TextView testResult;

    @Override
    int addTitle() {
        return R.string.proxy_add;
    }

    @Override
    int editTitle() {
        return R.string.proxy_edit;
    }

    @Override
    int formLayout() {
        return R.layout.form_proxy;
    }

    @Override
    void bind(View form, String id) {
        ProxyConfig existing = id == null ? null : store().config().proxy(id);
        proxy = existing == null ? new ProxyConfig() : existing.copy();

        smartUrl = form.findViewById(R.id.smart_url);
        smartUrlStatus = form.findViewById(R.id.smart_url_status);
        name = form.findViewById(R.id.name);
        host = form.findViewById(R.id.host);
        port = form.findViewById(R.id.port);
        username = form.findViewById(R.id.username);
        password = form.findViewById(R.id.password);
        sendHostname = form.findViewById(R.id.send_hostname);
        testButton = form.findViewById(R.id.btn_test_proxy);
        testResult = form.findViewById(R.id.test_result);

        name.setText(proxy.name);
        host.setText(proxy.host);
        port.setText(String.valueOf(proxy.port));
        username.setText(proxy.username);
        password.setText(proxy.password);
        sendHostname.setChecked(proxy.sendHostname);

        kindGroup = form.findViewById(R.id.kind);
        ProxyKind[] kinds = ProxyKind.values();
        String[] labels = new String[kinds.length];
        for (int i = 0; i < kinds.length; i++) {
            labels[i] = kinds[i].name();
        }
        kindButtonIds = Toggles.fill(kindGroup, labels, proxy.kind.ordinal(), index -> proxy.kind = kinds[index]);

        form.findViewById(R.id.btn_paste_clipboard).setOnClickListener(v -> pasteFromClipboard());
        form.findViewById(R.id.btn_apply_url).setOnClickListener(v -> applySmartUrl(smartUrl.getText().toString()));
        testButton.setOnClickListener(v -> runLatencyTest());
    }

    private void pasteFromClipboard() {
        ClipboardManager manager = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
        if (manager == null || !manager.hasPrimaryClip()) {
            showSmartStatus(getString(R.string.proxy_clipboard_empty), false);
            return;
        }
        ClipData clip = manager.getPrimaryClip();
        if (clip == null || clip.getItemCount() == 0) {
            showSmartStatus(getString(R.string.proxy_clipboard_empty), false);
            return;
        }
        CharSequence text = clip.getItemAt(0).coerceToText(this);
        String raw = text == null ? "" : text.toString().trim();
        if (raw.isEmpty()) {
            showSmartStatus(getString(R.string.proxy_clipboard_empty), false);
            return;
        }
        smartUrl.setText(raw);
        applySmartUrl(raw);
    }

    private void applySmartUrl(String raw) {
        ProxyUrlParser.Parsed parsed = ProxyUrlParser.parse(raw);
        if (parsed == null) {
            showSmartStatus(getString(R.string.proxy_url_invalid), false);
            return;
        }
        proxy.kind = parsed.kind;
        if (kindButtonIds != null && parsed.kind.ordinal() < kindButtonIds.length) {
            kindGroup.check(kindButtonIds[parsed.kind.ordinal()]);
        }
        host.setText(parsed.host);
        port.setText(String.valueOf(parsed.port));
        username.setText(parsed.username);
        password.setText(parsed.password);
        testResult.setVisibility(View.GONE);
        showSmartStatus(getString(R.string.proxy_url_applied), true);
    }

    private void showSmartStatus(String message, boolean ok) {
        smartUrlStatus.setText(message);
        smartUrlStatus.setTextColor(ContextCompat.getColor(this, ok ? R.color.pill_proxy_fg : R.color.pill_block_fg));
        smartUrlStatus.setVisibility(View.VISIBLE);
    }

    private void runLatencyTest() {
        int portNumber = parsePort(port.getText().toString());
        String hostName = host.getText().toString().trim();
        if (hostName.isEmpty() || portNumber < 0) {
            Toast.makeText(this, R.string.proxy_invalid, Toast.LENGTH_SHORT).show();
            return;
        }
        ProxyConfig candidate = proxy.copy();
        candidate.host = hostName;
        candidate.port = portNumber;
        candidate.username = username.getText().toString();
        candidate.password = password.getText().toString();

        testButton.setEnabled(false);
        showTestBadge(getString(R.string.proxy_testing), R.color.pill_warn_fg, R.color.pill_warn_bg);

        ProxyLatencyTester.testAsync(candidate, result -> runOnUiThread(() -> {
            if (isFinishing() || isDestroyed()) {
                return;
            }
            testButton.setEnabled(true);
            if (result.ok) {
                showTestBadge(
                        getString(R.string.proxy_test_ok, candidate.kind.name(), result.latencyMs),
                        R.color.pill_proxy_fg,
                        R.color.pill_proxy_bg
                );
            } else {
                showTestBadge(
                        getString(R.string.proxy_test_failed, result.error),
                        R.color.pill_block_fg,
                        R.color.pill_block_bg
                );
            }
        }));
    }

    private void showTestBadge(String text, int fgRes, int bgRes) {
        testResult.setText(text);
        testResult.setTextColor(ContextCompat.getColor(this, fgRes));
        ViewCompat.setBackgroundTintList(testResult, ColorStateList.valueOf(ContextCompat.getColor(this, bgRes)));
        testResult.setVisibility(View.VISIBLE);
    }

    @Override
    boolean save(ConfigStore store) {
        int portNumber = parsePort(port.getText().toString());
        String hostName = host.getText().toString().trim();
        if (hostName.isEmpty() || portNumber < 0) {
            Toast.makeText(this, R.string.proxy_invalid, Toast.LENGTH_SHORT).show();
            return false;
        }
        proxy.name = name.getText().toString().trim();
        proxy.host = hostName;
        proxy.port = portNumber;
        proxy.username = username.getText().toString();
        proxy.password = password.getText().toString();
        proxy.sendHostname = sendHostname.isChecked();
        store.update(config -> upsert(config.proxies, proxy, item -> item.id));
        return true;
    }

    @Override
    void delete(AppConfig config, String id) {
        config.removeProxy(id);
    }

    /** The port, or -1 when the text is not a number from 1 to 65535. */
    private static int parsePort(String text) {
        try {
            int value = Integer.parseInt(text.trim());
            return value >= 1 && value <= 65535 ? value : -1;
        } catch (NumberFormatException e) {
            return -1;
        }
    }
}
