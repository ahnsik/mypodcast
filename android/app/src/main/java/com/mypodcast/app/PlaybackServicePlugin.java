package com.mypodcast.app;

import android.Manifest;
import android.content.Intent;
import android.os.Build;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/** JS ↔ PlaybackService 연결. JS: capacitorExports.registerPlugin('PlaybackService') */
@CapacitorPlugin(
    name = "PlaybackService",
    permissions = { @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = "notifications") }
)
public class PlaybackServicePlugin extends Plugin {

    private static PlaybackServicePlugin instance;
    private boolean askedPermission = false;

    @Override
    public void load() {
        instance = this;
    }

    static void emit(String action) {
        if (instance == null) return;
        JSObject data = new JSObject();
        data.put("action", action);
        instance.notifyListeners("control", data);
    }

    /** 재생 상태를 알림/미디어 세션에 반영합니다. 서비스가 없으면 시작합니다. */
    @PluginMethod
    public void update(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33 && !askedPermission
            && getPermissionState("notifications") != PermissionState.GRANTED) {
            askedPermission = true;
            requestPermissionForAlias("notifications", call, "afterPermission");
            return;
        }
        applyUpdate(call);
    }

    @PermissionCallback
    private void afterPermission(PluginCall call) {
        applyUpdate(call);
    }

    private void applyUpdate(PluginCall call) {
        String title = call.getString("title", "");
        String text = call.getString("text", "");
        boolean playing = Boolean.TRUE.equals(call.getBoolean("playing", false));
        boolean live = Boolean.TRUE.equals(call.getBoolean("live", false));
        boolean hasNext = Boolean.TRUE.equals(call.getBoolean("hasNext", false));

        PlaybackService svc = PlaybackService.instance;
        if (svc != null) {
            // 이미 실행 중이면 직접 갱신 (백그라운드에서 서비스 재시작 제한을 피함)
            svc.apply(title, text, playing, live, hasNext);
            call.resolve();
            return;
        }
        if (!playing) {
            call.resolve();
            return;
        }
        Intent i = new Intent(getContext(), PlaybackService.class)
            .setAction(PlaybackService.ACTION_UPDATE)
            .putExtra("title", title)
            .putExtra("text", text)
            .putExtra("playing", playing)
            .putExtra("live", live)
            .putExtra("hasNext", hasNext);
        try {
            ContextCompat.startForegroundService(getContext(), i);
            call.resolve();
        } catch (Exception e) {
            call.reject("재생 서비스를 시작할 수 없습니다: " + e.getMessage());
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        getContext().stopService(new Intent(getContext(), PlaybackService.class));
        call.resolve();
    }
}
