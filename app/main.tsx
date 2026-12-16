const params = new URLSearchParams(location.search)

if (params.has('embed')) {
  const { boot } = await import('./runtime')
  await boot(params)
} else {
  const { mount } = await import('./viewer')
  mount()
}

export {}
