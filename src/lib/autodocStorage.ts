import { getAutodocBucketEnv } from './env'

const envBucket = getAutodocBucketEnv().trim()

export const AUTODOC_BUCKET = envBucket.length > 0 ? envBucket : 'autodoc'