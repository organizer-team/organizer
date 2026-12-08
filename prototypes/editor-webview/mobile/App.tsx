// One screen: native controls on top, the bundled editor (assets/editor.html) in a WebView below.
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  useColorScheme,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { Asset } from "expo-asset";
import { File } from "expo-file-system";
import {
  PROTOCOL_VERSION,
  parseEditorToNative,
  type ConnectionStatus,
  type NativeToEditor,
  type Theme,
} from "@ew/shared";

// Emulator defaults: Android emulator reaches the host as 10.0.2.2, the iOS simulator as localhost.
// A physical phone needs the computer's LAN address, e.g. EXPO_PUBLIC_COLLAB_URL=ws://192.168.1.20:1234.
const DEFAULT_SERVER =
  process.env.EXPO_PUBLIC_COLLAB_URL ?? (Platform.OS === "android" ? "ws://10.0.2.2:1234" : "ws://localhost:1234");

/** Loads the editor HTML shipped inside the app (works offline: no dev server, no network). */
function useEditorHtml() {
  const [html, setHtml] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    (async () => {
      const [asset] = await Asset.loadAsync(require("./assets/editor.html"));
      if (!asset?.localUri) throw new Error("editor asset has no localUri");
      setHtml(await new File(asset.localUri).text());
    })().catch((e) => setError(String(e)));
  }, []);
  return { html, error };
}

export default function App() {
  return (
    <SafeAreaProvider>
      <Screen />
    </SafeAreaProvider>
  );
}

function Screen() {
  const system = useColorScheme();
  const { html, error: loadError } = useEditorHtml();
  // react-native-webview 14.0.1 declares `class WebView<P = undefined>` with props `WebViewProps & P`;
  // `X & undefined` is `never`, so every prop fails to type-check. An explicit `{}` type argument avoids it.
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  const web = useRef<WebView<{}>>(null);
  // Counts `ready` messages: a reloaded page announces itself again and must get a fresh init.
  const [readyCount, setReadyCount] = useState(0);
  const ready = readyCount > 0;
  const [docId, setDocId] = useState("demo");
  const [serverUrl, setServerUrl] = useState(DEFAULT_SERVER);
  // Text fields edit drafts; the session is re-initialised only on submit / end of editing.
  const [docDraft, setDocDraft] = useState("demo");
  const [serverDraft, setServerDraft] = useState(DEFAULT_SERVER);
  const [viewer, setViewer] = useState(false);
  const [theme, setTheme] = useState<Theme>(system === "dark" ? "dark" : "light");
  const [status, setStatus] = useState<ConnectionStatus | "-">("-");
  const [height, setHeight] = useState(0);
  const [focused, setFocused] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);

  const post = useCallback((m: NativeToEditor) => {
    // injectJavaScript is the documented, platform-neutral way to call into the page.
    web.current?.injectJavaScript(`window.__editorBridge && window.__editorBridge.receive(${JSON.stringify(JSON.stringify(m))}); true;`);
  }, []);

  // (Re)initialise when the editor is ready or the document / role / server changes.
  useEffect(() => {
    if (!ready) return;
    const name = Platform.OS;
    post({
      v: PROTOCOL_VERSION,
      type: "init",
      token: `${viewer ? "viewer" : "editor"}:${name}`,
      docId,
      serverUrl,
      theme,
      readOnly: viewer,
      userName: name,
    });
    // theme is sent separately below so a theme switch does not reconnect
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readyCount, docId, serverUrl, viewer, post]);

  useEffect(() => {
    if (ready) post({ v: PROTOCOL_VERSION, type: "setTheme", theme });
  }, [ready, theme, post]);

  const onMessage = useCallback((e: WebViewMessageEvent) => {
    const parsed = parseEditorToNative(e.nativeEvent.data);
    if (!parsed.ok) return setLastError(`bad message from editor: ${parsed.error}`);
    const m = parsed.message;
    switch (m.type) {
      case "ready":
        setReadyCount((n) => n + 1);
        break;
      case "connection":
        setStatus(m.status);
        break;
      case "height":
        setHeight(m.height);
        break;
      case "focus":
        setFocused(m.focused);
        break;
      case "error":
        setLastError(`${m.code}: ${m.message}`);
        break;
    }
  }, []);

  const dark = theme === "dark";
  const fg = { color: dark ? "#eee" : "#111" };
  return (
    <SafeAreaView style={[styles.fill, { backgroundColor: dark ? "#1f1f1f" : "#fff" }]} edges={["top", "left", "right"]}>
      <StatusBar style={dark ? "light" : "dark"} />
      <View style={styles.bar}>
        <TextInput style={[styles.input, fg]} value={docDraft} onChangeText={setDocDraft} onEndEditing={() => docDraft && setDocId(docDraft)} onSubmitEditing={() => docDraft && setDocId(docDraft)} autoCapitalize="none" placeholder="doc id" />
        <TextInput
          style={[styles.input, styles.wide, fg]}
          value={serverDraft}
          onChangeText={setServerDraft}
          onEndEditing={() => setServerUrl(serverDraft)}
          onSubmitEditing={() => setServerUrl(serverDraft)}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="ws://host:1234"
        />
      </View>
      <View style={styles.bar}>
        <Button label={viewer ? "Viewer (read-only)" : "Editor"} onPress={() => setViewer((v) => !v)} />
        <Button label={dark ? "Dark" : "Light"} onPress={() => setTheme((t) => (t === "dark" ? "light" : "dark"))} />
        <Text style={[styles.info, fg]} testID="status">
          {status} · h {height} · {focused ? "focus" : "blur"}
        </Text>
      </View>
      {lastError || loadError ? <Text style={styles.error}>{lastError ?? loadError}</Text> : null}
      <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        {html ? (
          <WebView<{}>
            ref={web}
            style={styles.fill}
            originWhitelist={["*"]}
            source={{ html }}
            onMessage={onMessage}
            javaScriptEnabled
            domStorageEnabled
            // iOS: let ProseMirror focus programmatically (e.g. after slash menu / toggle tap) and show the keyboard.
            keyboardDisplayRequiresUserAction={false}
            // iOS: remove the "< > Done" bar above the keyboard, it hides content and duplicates the editor's UI.
            hideKeyboardAccessoryView
            // iOS: the page handles safe areas itself (viewport-fit=cover + env()); avoid double insets.
            automaticallyAdjustContentInsets={false}
            contentInsetAdjustmentBehavior="never"
            // Android: only open nothing new; links in documents should be handled natively later.
            setSupportMultipleWindows={false}
            webviewDebuggingEnabled={__DEV__}
            onContentProcessDidTerminate={() => {
              // The reloaded page sends `ready` again, which bumps readyCount and re-sends init.
              web.current?.reload();
            }}
            onError={(e: { nativeEvent: { description: string } }) => setLastError(`webview: ${e.nativeEvent.description}`)}
          />
        ) : (
          <ActivityIndicator style={styles.fill} />
        )}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function Button({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={styles.button}>
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  bar: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 8, paddingVertical: 4 },
  input: { borderWidth: 1, borderColor: "#999", borderRadius: 6, paddingHorizontal: 8, paddingVertical: 4, minWidth: 80 },
  wide: { flex: 1 },
  info: { flex: 1, fontSize: 12 },
  error: { color: "#c92a2a", paddingHorizontal: 8, fontSize: 12 },
  button: { backgroundColor: "#1971c2", borderRadius: 6, paddingHorizontal: 10, paddingVertical: 6 },
  buttonText: { color: "#fff" },
});
