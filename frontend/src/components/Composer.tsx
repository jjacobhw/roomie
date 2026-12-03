import { useState } from 'react';
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { SendResult, UploadResult } from '../hooks/useConversation';
import { colors } from '../constants/colors';
import { alertToggleAfterSend } from '../utils/messages';
import { ATTACHMENT_CONTENT_TYPES, PickedFile, isPreviewableImage } from '../types/messaging';

type Props = {
  onSend: (messageText: string, attachmentIds: string[], isAlert: boolean) => Promise<SendResult>;
  sending: boolean;
  onAttach: (file: PickedFile) => Promise<UploadResult>;
  uploading: boolean;
};

// A file that finished uploading and will go out with the next message.
// `uri` is the local copy, used for the thumbnail.
type Attached = { id: string; name: string; mimeType: string; uri: string };

// The text box, photo and file buttons, and send button. Keeps its own draft text and the file waiting to
// be sent, and shows send and upload errors (like the 3-second limit) underneath.
export function Composer({ onSend, sending, onAttach, uploading }: Props) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [attached, setAttached] = useState<Attached | null>(null);
  // When on, the next message is posted as an alert and pinned at the top of the chat.
  const [asAlert, setAsAlert] = useState(false);

  const canSend = (draft.trim().length > 0 || attached !== null) && !sending && !uploading;

  async function handleSend() {
    if (!canSend) return;
    const result = await onSend(draft, attached ? [attached.id] : [], asAlert);
    if (result.ok) {
      setDraft('');
      setAsAlert(alertToggleAfterSend(asAlert, true));
      setAttached(null);
      setError(null);
    } else {
      // Keep the draft so the user can just press send again.
      setAsAlert(alertToggleAfterSend(asAlert, false));
      setError(result.error);
    }
  }

  // Uploads a picked file and, on success, holds it until the send button is pressed.
  async function upload(file: PickedFile) {
    const result = await onAttach(file);
    if (result.ok) {
      // Wait for the send button: the file goes out with the next message.
      setAttached({ id: result.attachment.id, name: file.name, mimeType: file.mimeType, uri: file.uri });
    } else {
      setError(result.error);
    }
  }

  // 📎 button: pick any allowed file (PDF, text, images). Builds a PickedFile and hands it to upload().
  async function handleAttach() {
    // Ignore taps while an upload is already running, so two uploads can't race.
    if (uploading) return;
    setError(null);

    const picked = await DocumentPicker.getDocumentAsync({
      type: ATTACHMENT_CONTENT_TYPES,
      copyToCacheDirectory: true,
      multiple: false,
    });
    if (picked.canceled || picked.assets.length === 0) return;

    const asset = picked.assets[0];
    // Some pickers don't report a size; read it from the file so the limit check is accurate.
    const sizeBytes = asset.size ?? (await (await fetch(asset.uri)).blob()).size;
    const mimeType = asset.mimeType ?? 'application/octet-stream';
    await upload({ uri: asset.uri, name: asset.name, mimeType, sizeBytes });
  }

  // Photo button: pick from the photo library. Same hand-off to upload() as handleAttach, but the size
  // and type are read from the actual image data (see below).
  async function handlePickPhoto() {
    if (uploading) return;
    setError(null);

    // The system photo picker needs no permission on iOS 14+.
    const picked = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsMultipleSelection: false,
      // Below 1 makes iOS re-encode HEIC photos as JPEG, which every device can show.
      quality: 0.8,
    });
    if (picked.canceled || picked.assets.length === 0) return;

    const asset = picked.assets[0];
    // Measure the bytes that will actually be uploaded. With quality < 1 the picker re-encodes the
    // photo, so asset.fileSize can describe the original and not match, and the signed upload
    // (which pins Content-Length) would then be rejected.
    const blob = await (await fetch(asset.uri)).blob();
    const sizeBytes = blob.size;
    const mimeType = blob.type || asset.mimeType || 'image/jpeg';
    // Library photos can lack a file name, so make one up from the time and type.
    const name = asset.fileName ?? `photo-${Date.now()}.${mimeType.split('/')[1] ?? 'jpg'}`;
    await upload({ uri: asset.uri, name, mimeType, sizeBytes });
  }

  return (
    <View>
      {attached && (
        <View style={styles.attachedRow}>
          {isPreviewableImage(attached.mimeType) ? (
            <Image accessibilityLabel={attached.name} source={{ uri: attached.uri }} style={styles.thumbnail} />
          ) : (
            <View style={[styles.thumbnail, styles.fileThumbnail]}>
              <Text style={styles.fileThumbnailText}>📄</Text>
            </View>
          )}
          <Text numberOfLines={1} style={styles.attachedName}>
            {attached.name}
          </Text>
          <Pressable
            // [BUTTON: Remove attachment] The ✕ on a picked file: drops it before sending.
            // Goes to: setAttached(null) (this screen only, no server call)
            accessibilityLabel="Remove attachment"
            accessibilityRole="button"
            onPress={() => setAttached(null)}
            style={styles.removeButton}
          >
            <Text style={styles.removeButtonText}>✕</Text>
          </Pressable>
        </View>
      )}
      <View style={styles.composer}>
        <TextInput
          accessibilityLabel="Message"
          onChangeText={(text) => {
            setDraft(text);
            setError(null);
          }}
          onSubmitEditing={handleSend}
          placeholder={asAlert ? 'Write an alert...' : 'Write a message...'}
          placeholderTextColor={colors.textFaint}
          returnKeyType="send"
          style={styles.input}
          value={draft}
        />
        <Pressable
          // [BUTTON: Post as alert] The bell: turns the next message into a pinned alert, or back to normal.
          // Goes to: setAsAlert -> sent as isAlert with the message by handleSend
          accessibilityLabel={asAlert ? 'Posting as alert (tap to turn off)' : 'Post as alert'}
          accessibilityRole="button"
          accessibilityState={{ selected: asAlert }}
          onPress={() => setAsAlert((on) => !on)}
          style={[styles.attachButton, asAlert && styles.alertButtonOn]}
        >
          <Text style={styles.attachButtonText}>🔔</Text>
        </Pressable>
        <Pressable
          // [BUTTON: Attach photo] Picks a photo from the library and uploads it.
          // Goes to: handlePickPhoto -> onAttach -> useConversation.upload -> uploadAttachment -> POST /conversations/:code/attachments, file to storage, POST /attachments/:id/complete
          accessibilityLabel="Attach photo"
          accessibilityRole="button"
          disabled={uploading}
          onPress={handlePickPhoto}
          style={styles.attachButton}
        >
          <Text style={styles.attachButtonText}>🖼️</Text>
        </Pressable>
        <Pressable
          // [BUTTON: Attach file] Picks a file (PDF, text, image) and uploads it.
          // Goes to: handleAttach -> onAttach -> useConversation.upload -> uploadAttachment -> POST /conversations/:code/attachments, file to storage, POST /attachments/:id/complete
          accessibilityLabel="Attach file"
          accessibilityRole="button"
          disabled={uploading}
          onPress={handleAttach}
          style={styles.attachButton}
        >
          {uploading ? (
            <ActivityIndicator color={colors.textMuted} size="small" />
          ) : (
            <Text style={styles.attachButtonText}>📎</Text>
          )}
        </Pressable>
        <Pressable
          // [BUTTON: Send message] The ↑ button: sends the message and any attachment.
          // Goes to: handleSend -> onSend -> useConversation.send -> sendMessage -> POST /messages/:code
          accessibilityLabel="Send message"
          accessibilityRole="button"
          disabled={!canSend}
          onPress={handleSend}
          style={[styles.sendButton, !canSend && styles.disabledSendButton]}
        >
          <Text style={styles.sendButtonText}>↑</Text>
        </Pressable>
      </View>
      {uploading && <Text style={styles.notice}>Uploading…</Text>}
      {error && <Text style={styles.error}>{error}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  composer: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 15,
    paddingRight: 5,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 25,
    backgroundColor: colors.surfaceMuted,
  },
  attachButton: {
    width: 38,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
  },
  attachButtonText: {
    fontSize: 20,
  },
  alertButtonOn: {
    borderRadius: 19,
    backgroundColor: colors.alertBackground,
    borderWidth: 1,
    borderColor: colors.alertBorder,
  },
  input: {
    flex: 1,
    color: colors.text,
    fontSize: 14,
    paddingVertical: 10,
  },
  sendButton: {
    width: 38,
    height: 38,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primary,
  },
  disabledSendButton: {
    backgroundColor: colors.primaryDisabled,
  },
  sendButtonText: {
    color: colors.onPrimary,
    fontSize: 23,
    fontWeight: '600',
    lineHeight: 27,
  },
  attachedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 8,
    padding: 6,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 14,
    backgroundColor: colors.surfaceMuted,
  },
  thumbnail: {
    width: 44,
    height: 44,
    borderRadius: 8,
  },
  fileThumbnail: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
  },
  fileThumbnailText: {
    fontSize: 22,
  },
  attachedName: {
    flex: 1,
    marginHorizontal: 10,
    color: colors.text,
    fontSize: 13,
  },
  removeButton: {
    width: 30,
    height: 30,
    alignItems: 'center',
    justifyContent: 'center',
  },
  removeButtonText: {
    color: colors.textMuted,
    fontSize: 15,
  },
  notice: {
    color: colors.textMuted,
    fontSize: 12,
    textAlign: 'center',
    marginTop: 8,
  },
  error: {
    color: colors.error,
    fontSize: 12,
    textAlign: 'center',
    marginTop: 8,
  },
});
