/** A photo from the camera, or a photo / PDF chosen on the phone. null = nothing chosen. */
import { Alert } from 'react-native'
import * as DocumentPicker from 'expo-document-picker'
import * as ImagePicker from 'expo-image-picker'

export type Paper = { uri: string; mime: string; name?: string | null }

export async function takePhoto(): Promise<Paper | null> {
  const perm = await ImagePicker.requestCameraPermissionsAsync()
  if (!perm.granted) {
    Alert.alert('Camera', 'Allow camera access to take the photo.')
    return null
  }
  const r = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.8, exif: false })
  const a = r.canceled ? null : r.assets?.[0]
  return a?.uri ? { uri: a.uri, mime: a.mimeType ?? 'image/jpeg' } : null
}

export async function chooseFile(): Promise<Paper | null> {
  const r = await DocumentPicker.getDocumentAsync({ type: ['image/*', 'application/pdf'], copyToCacheDirectory: true })
  const a = r.canceled ? null : r.assets?.[0]
  return a?.uri ? { uri: a.uri, mime: a.mimeType || (a.name?.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg'), name: a.name } : null
}
