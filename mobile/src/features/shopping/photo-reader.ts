import { requireOptionalNativeModule } from 'expo';
import { screenedObservations, type PhotoObservations } from './photo-observations';

export async function readShoppingPhoto(jpeg: string): Promise<PhotoObservations> {
  const reader = requireOptionalNativeModule<{ observations(jpeg: string): Promise<PhotoObservations> }>('NexdoPhoto');
  if (!reader) throw Error('Update the Android app to identify photos on the device. You can still enter details manually.');
  const observations = screenedObservations(await reader.observations(jpeg));
  if (!observations.labels.length && !observations.text.length)
    throw Error('No clear product found. Try a closer photo or enter the details manually.');
  return observations;
}
