package com.interceptsuite.proxybridge.ui;

import com.interceptsuite.proxybridge.model.ProxyConfig;
import com.interceptsuite.proxybridge.model.ProxyKind;

import java.io.DataInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** On-demand TCP / SOCKS5 handshake latency tester. Never runs automatically in the background. */
final class ProxyLatencyTester {
    private static final int TIMEOUT_MS = 4000;
    private static final ExecutorService EXECUTOR = Executors.newCachedThreadPool(runnable -> {
        Thread thread = new Thread(runnable, "pb-proxy-test");
        thread.setDaemon(true);
        return thread;
    });

    interface Callback {
        void onResult(Result result);
    }

    static final class Result {
        final boolean ok;
        final int latencyMs;
        final String error;

        private Result(boolean ok, int latencyMs, String error) {
            this.ok = ok;
            this.latencyMs = latencyMs;
            this.error = error;
        }

        static Result success(int latencyMs) {
            return new Result(true, Math.max(1, latencyMs), null);
        }

        static Result failure(String error) {
            return new Result(false, -1, error == null || error.isEmpty() ? "Connection failed" : error);
        }
    }

    private ProxyLatencyTester() {
    }

    static void testAsync(ProxyConfig proxy, Callback callback) {
        ProxyConfig snapshot = proxy.copy();
        EXECUTOR.execute(() -> callback.onResult(testBlocking(snapshot)));
    }

    static Result testBlocking(ProxyConfig proxy) {
        String host = proxy.host == null ? "" : proxy.host.trim();
        if (host.isEmpty() || proxy.port < 1 || proxy.port > 65535) {
            return Result.failure("Invalid host or port");
        }

        long startNanos = System.nanoTime();
        try (Socket socket = new Socket()) {
            socket.setSoTimeout(TIMEOUT_MS);
            socket.connect(new InetSocketAddress(host, proxy.port), TIMEOUT_MS);

            if (proxy.kind == ProxyKind.SOCKS5) {
                performSocks5Handshake(socket, proxy);
            }
            int elapsedMs = (int) Math.round((System.nanoTime() - startNanos) / 1_000_000.0);
            return Result.success(elapsedMs);
        } catch (IOException e) {
            return Result.failure(e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName());
        }
    }

    private static void performSocks5Handshake(Socket socket, ProxyConfig proxy) throws IOException {
        OutputStream out = socket.getOutputStream();
        DataInputStream in = new DataInputStream(socket.getInputStream());

        if (proxy.hasCredentials()) {
            out.write(new byte[]{0x05, 0x02, 0x00, 0x02});
        } else {
            out.write(new byte[]{0x05, 0x01, 0x00});
        }
        out.flush();

        byte[] reply = new byte[2];
        in.readFully(reply);
        if (reply[0] != 0x05) {
            throw new IOException("Not a SOCKS5 proxy");
        }

        int method = reply[1] & 0xFF;
        if (method == 0x00) {
            return;
        }
        if (method == 0x02) {
            byte[] user = proxy.username.getBytes(StandardCharsets.UTF_8);
            byte[] pass = (proxy.password == null ? "" : proxy.password).getBytes(StandardCharsets.UTF_8);
            if (user.length > 255 || pass.length > 255) {
                throw new IOException("Credentials too long");
            }
            byte[] auth = new byte[3 + user.length + pass.length];
            auth[0] = 0x01;
            auth[1] = (byte) user.length;
            System.arraycopy(user, 0, auth, 2, user.length);
            auth[2 + user.length] = (byte) pass.length;
            System.arraycopy(pass, 0, auth, 3 + user.length, pass.length);
            out.write(auth);
            out.flush();

            byte[] authReply = new byte[2];
            in.readFully(authReply);
            if (authReply[0] != 0x01 || authReply[1] != 0x00) {
                throw new IOException("Authentication failed");
            }
            return;
        }
        if (method == 0xFF) {
            throw new IOException("Auth method rejected");
        }
        throw new IOException("Unsupported SOCKS5 auth");
    }
}
