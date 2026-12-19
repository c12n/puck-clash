package com.c12n.puckclash

import android.annotation.SuppressLint
import androidx.appcompat.app.AppCompatActivity
import com.google.android.material.color.DynamicColors
import android.os.Bundle
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient

// Puck Clash for Android. Copyright (c) 2026 c12n Apps. MIT licensed.
// The game is bundled in assets/web so it plays offline, and it
// fetches live NHL data from the self-hosted Puck Clash server.
class MainActivity : AppCompatActivity() {
    private lateinit var webView: WebView

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        // Material 3 dynamic colour, taken from the device wallpaper.
        DynamicColors.applyToActivityIfAvailable(this)
        super.onCreate(savedInstanceState)
        webView = WebView(this)
        webView.settings.javaScriptEnabled = true
        webView.settings.domStorageEnabled = true // keeps the saved game
        webView.settings.cacheMode = WebSettings.LOAD_DEFAULT
        webView.webViewClient = WebViewClient()
        webView.setBackgroundColor(0xFF071A2E.toInt())
        setContentView(webView)
        webView.loadUrl("file:///android_asset/web/index.html")
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (webView.canGoBack()) webView.goBack() else super.onBackPressed()
    }
}
