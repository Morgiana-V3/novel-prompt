export interface CommunitySite {
  label: string
  home: string
  partition: string
  origins: string[]
  imageOrigins: string[]
}

export const communitySites: CommunitySite[] = [
  {
    label: 'NovelAI Explore',
    home: 'https://novelai.net/explore/gallery',
    partition: 'novelai-public-explore',
    origins: ['https://novelai.net'],
    imageOrigins: ['https://explore.novelai.net'],
  },
]

const postId = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const detailPath = new RegExp('^/explore/image/' + postId + '/?$', 'i')
const imagePath = new RegExp('^/post/(?:thumbnail|blob)/' + postId + '/?$', 'i')

export function isPublicGalleryPage(value: string) {
  const url = URL.parse(value)
  return (
    url?.origin === 'https://novelai.net' &&
    (url.pathname.replace(/\/$/, '') === '/explore/gallery' || detailPath.test(url.pathname))
  )
}

export function isPublicGalleryImage(url: URL) {
  return url.origin === 'https://explore.novelai.net' && imagePath.test(url.pathname)
}
