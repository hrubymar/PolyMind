package cz.martin.polymind;

import android.content.Intent;
import android.os.Bundle;

import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(PolyMindWebViewsPlugin.class);
        super.onCreate(savedInstanceState);
        // Odkaz z e-mailu („Otevřít v PolyMind“, magic link):
        // předat pluginu, JS vrstva ho nasměruje do panelu podle
        // domény. Studený start i běhící aplikace (onNewIntent).
        PolyMindWebViewsPlugin.handleOpenIntent(getIntent());
        EdgeToEdge.enable(this);
        // Zpět nejdřív nabídnout JS vrstvě (zavřít overlay, historie
        // panelu); ta případně zavolá exitApp.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (!PolyMindWebViewsPlugin.handleBackPressed()) {
                    setEnabled(false);
                    getOnBackPressedDispatcher().onBackPressed();
                }
            }
        });
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        PolyMindWebViewsPlugin.handleOpenIntent(intent);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        PolyMindWebViewsPlugin.handleActivityResult(requestCode, resultCode, data);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions,
                                           int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        PolyMindWebViewsPlugin.handlePermissionResult(requestCode);
    }
}
