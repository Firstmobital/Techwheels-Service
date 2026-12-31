import { Linking, Platform } from 'react-native'
import * as FileSystem from 'expo-file-system/legacy'
import * as Sharing from 'expo-sharing'

/** Opens the phone's share / print sheet for a PDF link; the browser when that is not possible. */
export async function openOrSharePdf(url: string, fileName: string) {
  if (Platform.OS === 'web') {
    await Linking.openURL(url)
    return
  }
  try {
    const safe = fileName.replace(/[^a-zA-Z0-9._-]+/g, '_')
    const target = `${FileSystem.cacheDirectory ?? ''}${safe}`
    if (target) {
      const dl = await FileSystem.downloadAsync(url, target)
      if (dl.status === 200 && (await Sharing.isAvailableAsync())) {
        await Sharing.shareAsync(dl.uri, {
          mimeType: 'application/pdf',
          dialogTitle: 'Share or Print Claim Form PDF',
          UTI: 'com.adobe.pdf',
        })
        return
      }
    }
  } catch {
    // Fallback to opening signed PDF directly in browser/viewer
  }
  await Linking.openURL(url)
}
