import tailwindcss from '@tailwindcss/vite'

export default defineNuxtConfig({
  compatibilityDate: '2026-09-01',
  devtools: { enabled: true },
  modules: [
    '@nuxt/content',
    '@nuxt/image',
    '@nuxtjs/sitemap',
    './modules/header-manifest',
  ],
  experimental: {
    extraPageMetaExtractionKeys: ['headerImmersive', 'isDark'],
  },
  css: ['~/assets/css/main.css'],
  vite: { plugins: [tailwindcss()] },
  content: {
    experimental: { sqliteConnector: 'native' },
    renderer: {
      alias: {
        a: 'ContentLink',
      },
    },
    build: {
      markdown: {
        // CommonMark 的强调定界符遇到中文标点会判定失效（`**…。**笔者` 不会加粗），
        // 而站内正文大量中文紧贴 `**`，必须换成 CJK 友好规则。
        remarkPlugins: {
          'remark-cjk-friendly': {},
        },
        rehypePlugins: {
          'rehype-external-links': {
            options: { target: '_blank' },
          },
        },
      },
    },
  },
  image: {
    dir: 'assets',
    format: ['webp'],
    quality: 82,
  },
  site: {
    url: 'https://ysumc.net',
    name: '燕山大学MC社',
  },
  nitro: {
    prerender: {
      crawlLinks: true,
      failOnError: true,
      routes: ['/sitemap.xml', '/anniversary'],
    },
  },
  routeRules: {
    '/__nuxt_content/**': { prerender: false },
  },
  app: {
    head: {
      htmlAttrs: { lang: 'zh-Hans-CN' },
      meta: [
        {
          name: 'viewport',
          content:
            'width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=0',
        },
      ],
      link: [{ rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' }],
      script: [
        { src: 'https://hm.baidu.com/hm.js?fa3da49c5f4c868bc9a8ae469ba4051f' },
      ],
    },
  },
  typescript: { typeCheck: true },
})
