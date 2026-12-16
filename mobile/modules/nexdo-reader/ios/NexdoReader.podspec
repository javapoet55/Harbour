Pod::Spec.new do |s|
  s.name = 'NexdoReader'
  s.version = '1.0.0'
  s.summary = 'Render device speech for NexDo Listen'
  s.description = 'Device-local narration for background audio playback'
  s.license = 'Proprietary'
  s.author = 'NexDo'
  s.homepage = 'https://nexdoapp.com'
  s.platforms = { :ios => '16.0' }
  s.source = { :git => 'https://github.com/javapoet55/Harbour.git' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.swift'
  s.swift_version = '5.0'
end
