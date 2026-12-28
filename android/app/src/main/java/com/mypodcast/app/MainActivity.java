package com.mypodcast.app;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(PlaybackServicePlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);

        // 뒤로 가기: 앱 안의 화면 이동을 먼저 처리하고, 더 갈 곳이 없으면
        // 액티비티를 종료하지 않고 백그라운드로 보냅니다 (재생 유지).
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                getBridge().getWebView().evaluateJavascript(
                    "window.mpHandleBack ? window.mpHandleBack() : false",
                    (value) -> {
                        if (!"true".equals(value)) moveTaskToBack(true);
                    }
                );
            }
        });
    }
}
