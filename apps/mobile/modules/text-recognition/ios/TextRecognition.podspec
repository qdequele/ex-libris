Pod::Spec.new do |s|
  s.name           = 'TextRecognition'
  s.version        = '1.0.0'
  s.summary        = 'Apple Vision text recognition for the shelf scan of Ex-libris'
  s.description    = s.summary
  s.author         = 'Ex-libris'
  s.homepage       = 'https://github.com/qdequele/ex-libris'
  s.license        = { :type => 'Private' }
  s.platforms      = { :ios => '15.1' }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  s.source_files = '**/*.{h,m,mm,swift}'
end
