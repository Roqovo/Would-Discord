package io.github.dovecoteescapee.byedpi.core;

import androidx.annotation.Keep;

@Keep
public final class TProxyService {
    static {
        System.loadLibrary("hev-socks5-tunnel");
    }

    public static native void TProxyStartService(String configPath, int fd);
    public static native void TProxyStopService();
    public static native long[] TProxyGetStats();
}
