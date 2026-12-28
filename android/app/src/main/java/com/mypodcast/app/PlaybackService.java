package com.mypodcast.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.support.v4.media.MediaMetadataCompat;
import android.support.v4.media.session.MediaSessionCompat;
import android.support.v4.media.session.PlaybackStateCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;

/**
 * 앱이 백그라운드에 있어도 WebView의 오디오 재생이 멈추지 않도록 유지하는 포그라운드 서비스.
 * 미디어 알림, 잠금 화면, 블루투스/이어폰 버튼 조작을 JS 쪽으로 전달합니다.
 */
public class PlaybackService extends Service {

    static final String ACTION_UPDATE = "com.mypodcast.app.UPDATE";
    static final String ACTION_PLAY = "com.mypodcast.app.PLAY";
    static final String ACTION_PAUSE = "com.mypodcast.app.PAUSE";
    static final String ACTION_NEXT = "com.mypodcast.app.NEXT";
    static final String ACTION_REWIND = "com.mypodcast.app.REWIND";
    static final String ACTION_STOP = "com.mypodcast.app.STOP";

    private static final String CHANNEL_ID = "playback";
    private static final int NOTIFICATION_ID = 1001;

    static PlaybackService instance;

    private MediaSessionCompat session;
    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;

    private String title = "";
    private String text = "";
    private boolean playing;
    private boolean live;
    private boolean hasNext;

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        createChannel();

        session = new MediaSessionCompat(this, "MyPodcast");
        session.setCallback(new MediaSessionCompat.Callback() {
            @Override public void onPlay() { PlaybackServicePlugin.emit("play"); }
            @Override public void onPause() { PlaybackServicePlugin.emit("pause"); }
            @Override public void onStop() { PlaybackServicePlugin.emit("stop"); }
            @Override public void onSkipToNext() { PlaybackServicePlugin.emit("next"); }
            @Override public void onFastForward() { PlaybackServicePlugin.emit("forward"); }
            @Override public void onRewind() { PlaybackServicePlugin.emit("rewind"); }
        });
        session.setActive(true);

        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "MyPodcast:playback");
        wakeLock.setReferenceCounted(false);
        WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        if (wm != null) {
            wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "MyPodcast:playback");
            wifiLock.setReferenceCounted(false);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : null;
        if (ACTION_UPDATE.equals(action)) {
            apply(
                intent.getStringExtra("title"),
                intent.getStringExtra("text"),
                intent.getBooleanExtra("playing", false),
                intent.getBooleanExtra("live", false),
                intent.getBooleanExtra("hasNext", false)
            );
        } else {
            // 서비스가 시작되면 5초 안에 포그라운드 알림을 띄워야 합니다.
            showNotification();
            if (ACTION_PLAY.equals(action)) PlaybackServicePlugin.emit("play");
            else if (ACTION_PAUSE.equals(action)) PlaybackServicePlugin.emit("pause");
            else if (ACTION_NEXT.equals(action)) PlaybackServicePlugin.emit("next");
            else if (ACTION_REWIND.equals(action)) PlaybackServicePlugin.emit("rewind");
            else if (ACTION_STOP.equals(action)) {
                PlaybackServicePlugin.emit("stop");
                stopSelf();
            }
        }
        return START_NOT_STICKY;
    }

    void apply(String title, String text, boolean playing, boolean live, boolean hasNext) {
        this.title = title != null ? title : "";
        this.text = text != null ? text : "";
        this.playing = playing;
        this.live = live;
        this.hasNext = hasNext;

        session.setMetadata(new MediaMetadataCompat.Builder()
            .putString(MediaMetadataCompat.METADATA_KEY_TITLE, this.title)
            .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, this.text)
            .putString(MediaMetadataCompat.METADATA_KEY_ALBUM, live ? "인터넷 라디오" : "팟캐스트")
            .build());

        long actions = PlaybackStateCompat.ACTION_PLAY | PlaybackStateCompat.ACTION_PAUSE
            | PlaybackStateCompat.ACTION_PLAY_PAUSE | PlaybackStateCompat.ACTION_STOP;
        if (!live) actions |= PlaybackStateCompat.ACTION_REWIND | PlaybackStateCompat.ACTION_FAST_FORWARD;
        if (hasNext) actions |= PlaybackStateCompat.ACTION_SKIP_TO_NEXT;
        session.setPlaybackState(new PlaybackStateCompat.Builder()
            .setActions(actions)
            .setState(playing ? PlaybackStateCompat.STATE_PLAYING : PlaybackStateCompat.STATE_PAUSED,
                PlaybackStateCompat.PLAYBACK_POSITION_UNKNOWN, 1f)
            .build());

        if (playing) {
            if (!wakeLock.isHeld()) wakeLock.acquire(6 * 60 * 60 * 1000L);
            if (wifiLock != null && !wifiLock.isHeld()) wifiLock.acquire();
        } else {
            releaseLocks();
        }
        showNotification();
    }

    private PendingIntent actionIntent(String action, int code) {
        Intent i = new Intent(this, PlaybackService.class).setAction(action);
        return PendingIntent.getService(this, code, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private void showNotification() {
        Intent open = new Intent(this, MainActivity.class)
            .setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
        PendingIntent content = PendingIntent.getActivity(this, 0, open,
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);

        NotificationCompat.Builder b = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_player)
            .setContentTitle(title.isEmpty() ? "MyPodcast" : title)
            .setContentText(text)
            .setSubText(live ? "LIVE" : null)
            .setContentIntent(content)
            .setDeleteIntent(actionIntent(ACTION_STOP, 5))
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setOngoing(playing)
            .setCategory(NotificationCompat.CATEGORY_TRANSPORT);

        int idx = 0;
        int[] compact = new int[3];
        int n = 0;
        if (!live) {
            b.addAction(android.R.drawable.ic_media_rew, "15초 뒤로", actionIntent(ACTION_REWIND, 1));
            compact[n++] = idx++;
        }
        if (playing) b.addAction(android.R.drawable.ic_media_pause, "일시정지", actionIntent(ACTION_PAUSE, 2));
        else b.addAction(android.R.drawable.ic_media_play, "재생", actionIntent(ACTION_PLAY, 3));
        compact[n++] = idx++;
        if (hasNext) {
            b.addAction(android.R.drawable.ic_media_next, "다음", actionIntent(ACTION_NEXT, 4));
            compact[n++] = idx++;
        }
        b.addAction(android.R.drawable.ic_menu_close_clear_cancel, "닫기", actionIntent(ACTION_STOP, 6));

        int[] compactView = new int[n];
        System.arraycopy(compact, 0, compactView, 0, n);
        b.setStyle(new androidx.media.app.NotificationCompat.MediaStyle()
            .setMediaSession(session.getSessionToken())
            .setShowActionsInCompactView(compactView));

        Notification notification = b.build();
        int type = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK : 0;
        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, type);
    }

    private void createChannel() {
        NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "재생 중", NotificationManager.IMPORTANCE_LOW);
        ch.setDescription("재생 중인 라디오/팟캐스트 조작");
        ch.setShowBadge(false);
        getSystemService(NotificationManager.class).createNotificationChannel(ch);
    }

    private void releaseLocks() {
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // 최근 앱 목록에서 앱을 밀어서 닫으면 재생도 종료합니다.
        stopSelf();
    }

    @Override
    public void onDestroy() {
        releaseLocks();
        session.setActive(false);
        session.release();
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        instance = null;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
