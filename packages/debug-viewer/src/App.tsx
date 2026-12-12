import { useCallback, useEffect, useState } from 'react'
import { Box, Tabs, Tab } from '@mui/material'
import { Routes, Route, useNavigate, useLocation, Navigate } from 'react-router-dom'
import type { VRM } from '@pixiv/three-vrm'
import type { VRMAnimation } from '@pixiv/three-vrm-animation'
import { Mesh, SkinnedMesh } from 'three'
import { VRMCanvas, TextureViewer, SceneInspector } from './components'
import { loadVRM, loadVRMFromFile, replaceVRMTextures, loadVRMAnimation, loadVRMAnimationFromFile } from './hooks'
import { loadVRM as loadVRMCore, optimizeModel, exportVRM, migrateVRM0ToVRM1, simplifyMeshes, type AtlasGenerationOptions, type CombinedMeshResult, type SimplifyStatistics, type TextureCompressionOptions } from '@webxr-jp/avatar-optimizer'
import type { DebugMode } from '@webxr-jp/mtoon-atlas'
import { MToonAtlasNodeMaterial } from '@webxr-jp/mtoon-atlas/nodes'
import { rendererMode } from './renderer-mode'
import { publicUrl } from './public-url'
import './App.css'

// WebGPU のときは MToonNodeMaterial を TSL 版のアトラスマテリアルに統合する
const atlasMaterialType = rendererMode === 'webgpu' ? MToonAtlasNodeMaterial : undefined

// テクスチャ圧縮オプション（デフォルト有効）
const DEFAULT_TEXTURE_COMPRESSION_OPTIONS: TextureCompressionOptions = {
  supercompression: true,
}

// 動作確認用のサンプルモーション。@pixiv/three-vrm のサンプル (test.vrma) を
// public/samples/ に同梱している。差し替える場合は public/vrma/ に置いてパスを変える。
// 取得元: https://github.com/pixiv/three-vrm/blob/dev/packages/three-vrm-animation/examples/models/test.vrma
const SAMPLE_VRMA_PATH = publicUrl('/samples/test.vrma')

function App()
{
  const navigate = useNavigate()
  const location = useLocation()
  const [vrm, setVRM] = useState<VRM | null>(null)
  // VRM のインプレース変更（最適化・マイグレーション）を子コンポーネントへ通知するカウンタ
  const [vrmRevision, setVrmRevision] = useState(0)
  const [vrmAnimation, setVRMAnimation] = useState<VRMAnimation | null>(null)
  // 再生中のモーションの表示名（同梱サンプル or 読み込んだファイル名）
  const [animationName, setAnimationName] = useState<string | null>(null)
  const [isLoadingAnimation, setIsLoadingAnimation] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [isOptimizing, setIsOptimizing] = useState(false)
  const [isReplacingTextures, setIsReplacingTextures] = useState(false)
  const [debugMode, setDebugMode] = useState<DebugMode>('none')
  const [springBoneEnabled, setSpringBoneEnabled] = useState(true)
  const [showBones, setShowBones] = useState(false)
  const [showColliders, setShowColliders] = useState(false)
  const [showPointLights, setShowPointLights] = useState(false)
  const [logShaderInfo, setLogShaderInfo] = useState(false)
  const [isReloading, setIsReloading] = useState(false)
  const [atlasOptions, setAtlasOptions] = useState<AtlasGenerationOptions>({
    defaultResolution: 2048,
  })
  const [lastExportSize, setLastExportSize] = useState<number | null>(null)
  const [isSimplifying, setIsSimplifying] = useState(false)
  const [lastSimplifyStats, setLastSimplifyStats] = useState<SimplifyStatistics | null>(null)
  const [removeUnusedBlendShapes, setRemoveUnusedBlendShapes] = useState(false)
  const [discardUnusedBlendShapeInfluence, setDiscardUnusedBlendShapeInfluence] = useState(false)

  // エラーを設定すると同時にコンソールにも出力するヘルパー
  const setErrorWithLog = useCallback((message: string | null) =>
  {
    if (message)
    {
      console.error(message)
    }
    setError(message)
  }, [])

  // URLに基づいて現在のタブインデックスを決定
  const getTabValue = (pathname: string) =>
  {
    if (pathname.startsWith('/textures')) return 1
    if (pathname.startsWith('/inspector')) return 2
    if (pathname.startsWith('/settings')) return 3
    return 0
  }

  const currentTab = getTabValue(location.pathname)

  const handleTabChange = (_event: React.SyntheticEvent, newValue: number) =>
  {
    switch (newValue)
    {
      case 0:
        navigate('/')
        break
      case 1:
        navigate('/textures')
        break
      case 2:
        navigate('/inspector')
        break
      case 3:
        navigate('/settings')
        break
      default:
        navigate('/')
    }
  }

  // 開発時のみ、ブラウザ自動操作から読み込み・最適化・表示を行えるよう公開する。
  // WebGL 用マテリアルで読み込んだ結果との比較などの検証に使う
  useEffect(() =>
  {
    if (!import.meta.env.DEV) return
    const target = window as unknown as { __viewerApp?: unknown }
    target.__viewerApp = { setVRM, loadVRM, loadVRMWithWebGLMaterials: loadVRMCore, optimizeModel, exportVRM }
    return () =>
    {
      delete target.__viewerApp
    }
  }, [])

  // 利用可能なデフォルトモデル一覧
  const defaultModels = [
    { name: 'AliciaSolid', path: publicUrl('/AliciaSolid.vrm') },
    // COLOR_0(頂点カラー)を持つモデルの回帰確認用。生成方法は
    // packages/avatar-optimizer/tools/inject-color0.js を参照
    { name: 'AliciaSolid (COLOR_0)', path: publicUrl('/AliciaSolid_COLOR0.vrm') },
    { name: 'Vivi', path: publicUrl('/Vivi.vrm') },
    { name: 'Vita', path: publicUrl('/Vita.vrm') },
    { name: 'seedsan', path: publicUrl('/seedsan.vrm') },
  ]
  const [selectedModel, setSelectedModel] = useState(defaultModels[0].path)

  // 起動時にデフォルト VRM を読み込み
  useEffect(() =>
  {
    const loadDefaultVRM = async () =>
    {
      setIsLoading(true)
      setError(null)

      const result = await loadVRM(selectedModel)

      if (result.isErr())
      {
        setErrorWithLog(result.error.message)
        setIsLoading(false)
        return
      }

      setVRM(result.value)
      setIsLoading(false)
    }

    loadDefaultVRM()
  }, [selectedModel, setErrorWithLog])

  const handleFileChange = useCallback(
    async (event: React.ChangeEvent<HTMLInputElement>) =>
    {
      const file = event.target.files?.[0]
      if (!file) return

      setIsLoading(true)
      setError(null)

      const result = await loadVRMFromFile(file)

      if (result.isErr())
      {
        setErrorWithLog(result.error.message)
        setIsLoading(false)
        return
      }

      setVRM(result.value)
      setIsLoading(false)
    },
    [setErrorWithLog],
  )

  /**
   * 最適化結果を UI に反映する
   *
   * MToonMaterial が無いモデルではアトラス化がスキップされ、
   * optimizeModel は成功を返す。そのままだと「押したのに何も起きない」
   * ように見えるため、スキップ理由を警告として表示する。
   * アトラス化をスキップした場合は KTX2 圧縮も行われない。
   */
  const reportOptimizationResult = useCallback(
    (result: CombinedMeshResult, label: string) =>
    {
      // 警告と統計は排他にしない。NO_MTOON_MATERIAL では簡略化が
      // 実行されているので、その統計を握り潰さないようにする
      if (result.atlasSkipped)
      {
        setErrorWithLog(`⚠ ${result.atlasSkipped.message}`)
      }
      console.log(`${label}:`, result.statistics)
    },
    [setErrorWithLog],
  )

  const handleOptimize = useCallback(async () =>
  {
    if (!vrm) return

    setIsOptimizing(true)
    setError(null)

    // optimizeModel が Err ではなく reject した場合もボタンを "Optimizing..." のまま
    // 固めないよう、終了処理は finally で必ず行う
    try
    {
      const result = await optimizeModel(vrm, {
        migrateVRM0ToVRM1: true,
        atlas: atlasOptions,
        atlasMaterialType,
        textureCompression: DEFAULT_TEXTURE_COMPRESSION_OPTIONS,
        removeUnusedBlendShapes: removeUnusedBlendShapes
          ? {
              unusedInfluence: discardUnusedBlendShapeInfluence
                ? 'discard'
                : 'bake',
            }
          : false,
      })

      if (result.isErr())
      {
        const err = result.error
        setErrorWithLog(`Optimization failed (${err.type}): ${err.message}`)
        return
      }

      reportOptimizationResult(result.value, 'Optimization successful')
      setVrmRevision((r) => r + 1)
    }
    finally
    {
      setIsOptimizing(false)
    }
  }, [vrm, atlasOptions, removeUnusedBlendShapes, discardUnusedBlendShapeInfluence, setErrorWithLog, reportOptimizationResult])

  // マイグレーションなしの最適化のみ（デバッグ用）
  const handleOptimizeOnly = useCallback(async () =>
  {
    if (!vrm) return

    setIsOptimizing(true)
    setError(null)

    // マイグレーションなしで最適化
    try
    {
      const result = await optimizeModel(vrm, {
        migrateVRM0ToVRM1: false,
        atlas: atlasOptions,
        atlasMaterialType,
        textureCompression: DEFAULT_TEXTURE_COMPRESSION_OPTIONS,
        removeUnusedBlendShapes: removeUnusedBlendShapes
          ? {
              unusedInfluence: discardUnusedBlendShapeInfluence
                ? 'discard'
                : 'bake',
            }
          : false,
      })

      if (result.isErr())
      {
        const err = result.error
        setErrorWithLog(`Optimization failed (${err.type}): ${err.message}`)
        return
      }

      reportOptimizationResult(
        result.value,
        'Optimization (without migration) successful',
      )
      setVrmRevision((r) => r + 1)
    }
    finally
    {
      setIsOptimizing(false)
    }
  }, [vrm, atlasOptions, removeUnusedBlendShapes, discardUnusedBlendShapeInfluence, setErrorWithLog, reportOptimizationResult])

  // マイグレーションのみ（デバッグ用）
  const handleMigrateOnly = useCallback(() =>
  {
    if (!vrm) return

    setError(null)

    // VRM1.0の場合はスキップ
    if (vrm.meta?.metaVersion === '1')
    {
      console.log('VRM1.0 detected, skipping migration')
      return
    }

    const result = migrateVRM0ToVRM1(vrm)

    if (result.isErr())
    {
      const err = result.error
      setErrorWithLog(`Migration failed (${err.type}): ${err.message}`)
      return
    }

    setVrmRevision((r) => r + 1)
    console.log('Migration successful')
  }, [vrm, setErrorWithLog])

  // メッシュ簡略化のみ（デバッグ用）
  const handleSimplifyOnly = useCallback(async () =>
  {
    if (!vrm) return

    setIsSimplifying(true)
    setError(null)

    // 表情メッシュを特定（簡略化から除外）
    const excludedMeshes = new Set<import('three').Mesh>()
    if (vrm.expressionManager)
    {
      for (const expression of vrm.expressionManager.expressions)
      {
        for (const bind of expression.binds)
        {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const bindAny = bind as any

          // MorphTargetBind
          if (bindAny.primitives)
          {
            for (const mesh of bindAny.primitives)
            {
              if (mesh && mesh.isMesh)
              {
                excludedMeshes.add(mesh)
              }
            }
          }
        }
      }
    }

    const result = await simplifyMeshes(vrm.scene, excludedMeshes, {
      targetRatio: 0.5, // 50%に削減
      morphTargetHandling: 'skip',
    })

    if (result.isErr())
    {
      const err = result.error
      setErrorWithLog(`Simplify failed (${err.type}): ${err.message}`)
      setIsSimplifying(false)
      return
    }

    const stats = result.value
    setLastSimplifyStats(stats)
    console.log('Simplify successful:', stats)
    console.log(`頂点: ${stats.originalVertexCount} -> ${stats.simplifiedVertexCount} (${(stats.vertexReductionRatio * 100).toFixed(1)}% 削減)`)
    console.log(`インデックス: ${stats.originalIndexCount} -> ${stats.simplifiedIndexCount} (${(stats.indexReductionRatio * 100).toFixed(1)}% 削減)`)

    // デバッグ: 簡略化後のメッシュ状態を確認
    console.log('=== Simplified Mesh Debug Info ===')
    vrm.scene.traverse((obj) =>
    {
      if (obj instanceof Mesh)
      {
        const geo = obj.geometry
        const posAttr = geo.getAttribute('position')
        const normalAttr = geo.getAttribute('normal')
        const skinIndexAttr = geo.getAttribute('skinIndex')
        const skinWeightAttr = geo.getAttribute('skinWeight')

        // 位置データにNaN/Infinityがないか確認
        let hasInvalidPosition = false
        if (posAttr)
        {
          for (let i = 0; i < Math.min(posAttr.count * 3, 100); i++)
          {
            if (!Number.isFinite(posAttr.array[i]))
            {
              hasInvalidPosition = true
              break
            }
          }
        }

        // SkinnedMesh固有の情報
        let skeletonInfo = null
        if (obj instanceof SkinnedMesh)
        {
          const skeleton = obj.skeleton
          skeletonInfo = skeleton
            ? {
              boneCount: skeleton.bones.length,
              boneMatricesLength: skeleton.boneMatrices?.length,
              hasBoneTexture: !!skeleton.boneTexture,
            }
            : 'no skeleton'
        }

        // skinIndex の値を確認（不正な値がないか）
        let maxSkinIndex = -1
        let hasInvalidSkinIndex = false
        if (skinIndexAttr)
        {
          for (let i = 0; i < skinIndexAttr.count * 4; i++)
          {
            const idx = skinIndexAttr.array[i]
            if (idx > maxSkinIndex) maxSkinIndex = idx
            if (!Number.isFinite(idx) || idx < 0)
            {
              hasInvalidSkinIndex = true
            }
          }
        }

        console.log({
          name: obj.name,
          type: obj.type,
          visible: obj.visible,
          frustumCulled: obj.frustumCulled,
          vertexCount: posAttr?.count,
          indexCount: geo.index?.count,
          indexType: geo.index?.array.constructor.name,
          drawRange: geo.drawRange,
          groups: geo.groups,
          groupsCount: geo.groups.length,
          boundingSphere: geo.boundingSphere
            ? { center: geo.boundingSphere.center.toArray(), radius: geo.boundingSphere.radius }
            : null,
          hasInvalidPosition,
          hasNormal: !!normalAttr,
          hasSkinIndex: !!skinIndexAttr,
          hasSkinWeight: !!skinWeightAttr,
          maxSkinIndex,
          hasInvalidSkinIndex,
          skeletonInfo,
          materialVisible: Array.isArray(obj.material)
            ? obj.material.map((m) => m.visible)
            : obj.material?.visible,
          materialCount: Array.isArray(obj.material) ? obj.material.length : 1,
        })
      }
    })
    console.log('=== End Debug Info ===')

    setIsSimplifying(false)
  }, [vrm, setErrorWithLog])

  const handleReplaceTextures = useCallback(async () =>
  {
    if (!vrm) return

    setIsReplacingTextures(true)
    setError(null)

    const result = await replaceVRMTextures(vrm, publicUrl('/uv.png'))

    if (result.isErr())
    {
      setErrorWithLog(`Texture replacement failed: ${result.error.message}`)
    }

    setIsReplacingTextures(false)
  }, [vrm, setErrorWithLog])

  const handleExportScene = useCallback(() =>
  {
    if (!vrm) return

    try
    {
      const sceneData = vrm.scene.toJSON()
      const jsonString = JSON.stringify(sceneData, null, 2)
      const blob = new Blob([jsonString], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${vrm.scene.name || 'vrm-scene'}.json`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
    } catch (err)
    {
      setErrorWithLog(`Export failed: ${String(err)}`)
    }
  }, [vrm, setErrorWithLog])

  const handleExportGLTF = useCallback(async () =>
  {
    if (!vrm) return

    const result = await exportVRM(vrm)

    if (result.isErr())
    {
      setErrorWithLog(`VRM export failed: ${result.error.message}`)
      return
    }

    const data = result.value
    const blob = new Blob([data], { type: 'application/octet-stream' })
    const filename = `${vrm.scene.name || 'vrm-model'}.vrm`

    // ファイルサイズを記録
    setLastExportSize(blob.size)
    // eslint-disable-next-line no-console
    console.log(`Export file size: ${(blob.size / 1024 / 1024).toFixed(2)} MB`)

    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
  }, [vrm, setLastExportSize, setErrorWithLog])

  const handlePlayAnimation = useCallback(async () =>
  {
    setIsLoadingAnimation(true)
    setError(null)

    const result = await loadVRMAnimation(SAMPLE_VRMA_PATH)

    if (result.isErr())
    {
      setErrorWithLog(result.error.message)
      setIsLoadingAnimation(false)
      return
    }

    setVRMAnimation(result.value)
    setAnimationName('test.vrma (three-vrm sample)')
    setIsLoadingAnimation(false)
  }, [setErrorWithLog])

  // 手元の VRMA ファイルでモーションを差し替える
  const handleAnimationFileChange = useCallback(
    async (event: React.ChangeEvent<HTMLInputElement>) =>
    {
      const file = event.target.files?.[0]
      // 同じファイルを選び直しても change が発火するようにリセットする
      event.target.value = ''
      if (!file) return

      setIsLoadingAnimation(true)
      setError(null)

      const result = await loadVRMAnimationFromFile(file)

      if (result.isErr())
      {
        setErrorWithLog(result.error.message)
        setIsLoadingAnimation(false)
        return
      }

      setVRMAnimation(result.value)
      setAnimationName(file.name)
      setIsLoadingAnimation(false)
    },
    [setErrorWithLog],
  )

  // Export VRM後にそのまま再読み込みする（エクスポート結果の確認用）
  const handleReloadExport = useCallback(async () =>
  {
    if (!vrm) return

    setIsReloading(true)
    setError(null)

    // エクスポート中の SpringBone 更新を停止（非同期処理中にボーンが動くのを防ぐ）
    const wasSpringBoneEnabled = springBoneEnabled
    setSpringBoneEnabled(false)

    const restoreSpringBone = () =>
    {
      if (wasSpringBoneEnabled)
      {
        setSpringBoneEnabled(true)
      }
    }

    const exportResult = await exportVRM(vrm)

    if (exportResult.isErr())
    {
      setErrorWithLog(`Export for reload failed: ${exportResult.error.message}`)
      setIsReloading(false)
      restoreSpringBone()
      return
    }

    const data = exportResult.value
    const blob = new Blob([data], { type: 'application/octet-stream' })

    // ファイルサイズを記録・表示
    setLastExportSize(blob.size)
    // eslint-disable-next-line no-console
    console.log(`Reload export file size: ${(blob.size / 1024 / 1024).toFixed(2)} MB`)

    const loadResult = await loadVRMFromFile(blob)

    if (loadResult.isErr())
    {
      setErrorWithLog(`Reload failed: ${loadResult.error.message}`)
      setIsReloading(false)
      restoreSpringBone()
      return
    }

    setVRM(loadResult.value)
    setVRMAnimation(null)
    setAnimationName(null)
    setIsReloading(false)
    restoreSpringBone()
  }, [vrm, springBoneEnabled, setErrorWithLog])

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100vh' }}>
      <Tabs value={currentTab} onChange={handleTabChange}>
        <Tab label="3D Viewport" />
        <Tab label="Textures" />
        <Tab label="Scene Inspector" />
        <Tab label="Settings" />
      </Tabs>

      <Box sx={{ flex: 1, overflow: 'hidden', position: 'relative' }}>
        {/* Canvas は常にレンダリング（コンテキスト保持） */}
        <VRMCanvas
          vrm={vrm}
          vrmRevision={vrmRevision}
          currentTab={currentTab}
          isLoading={isLoading}
          error={error}
          onFileChange={handleFileChange}
          onOptimize={handleOptimize}
          isOptimizing={isOptimizing}
          onOptimizeOnly={handleOptimizeOnly}
          onMigrateOnly={handleMigrateOnly}
          onExportScene={handleExportScene}
          onExportGLTF={handleExportGLTF}
          onReplaceTextures={handleReplaceTextures}
          isReplacingTextures={isReplacingTextures}
          vrmAnimation={vrmAnimation}
          onPlayAnimation={handlePlayAnimation}
          animationName={animationName}
          isLoadingAnimation={isLoadingAnimation}
          onAnimationFileChange={handleAnimationFileChange}
          debugMode={debugMode}
          onDebugModeChange={setDebugMode}
          springBoneEnabled={springBoneEnabled}
          onSpringBoneEnabledChange={setSpringBoneEnabled}
          showBones={showBones}
          onShowBonesChange={setShowBones}
          showColliders={showColliders}
          onShowCollidersChange={setShowColliders}
          showPointLights={showPointLights}
          onShowPointLightsChange={setShowPointLights}
          logShaderInfo={logShaderInfo}
          onLogShaderInfoChange={setLogShaderInfo}
          onReloadExport={handleReloadExport}
          isReloading={isReloading}
          atlasOptions={atlasOptions}
          onAtlasOptionsChange={setAtlasOptions}
          lastExportSize={lastExportSize}
          onSimplifyOnly={handleSimplifyOnly}
          isSimplifying={isSimplifying}
          lastSimplifyStats={lastSimplifyStats}
          removeUnusedBlendShapes={removeUnusedBlendShapes}
          onRemoveUnusedBlendShapesChange={setRemoveUnusedBlendShapes}
          discardUnusedBlendShapeInfluence={discardUnusedBlendShapeInfluence}
          onDiscardUnusedBlendShapeInfluenceChange={setDiscardUnusedBlendShapeInfluence}
          defaultModels={defaultModels}
          selectedModel={selectedModel}
          onSelectModel={setSelectedModel}
        />

        {/* Routes でオーバーレイを管理 */}
        <Routes>
          <Route path="/" element={null} />
          <Route
            path="/textures"
            element={
              <Box
                sx={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  right: 0,
                  bottom: 0,
                  background: 'white',
                  overflow: 'auto',
                  zIndex: 10,
                }}
              >
                <TextureViewer vrm={vrm} />
              </Box>
            }
          />
          <Route
            path="/inspector"
            element={
              <Box
                sx={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  right: 0,
                  bottom: 0,
                  background: 'white',
                  overflow: 'hidden',
                  zIndex: 10,
                }}
              >
                <SceneInspector vrm={vrm} />
              </Box>
            }
          />
          <Route
            path="/settings"
            element={
              <Box
                sx={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  right: 0,
                  bottom: 0,
                  background: 'white',
                  overflow: 'auto',
                  zIndex: 10,
                  p: 2,
                }}
              >
                <p>Settings tab (coming soon)</p>
              </Box>
            }
          />
          {/* 未定義のパスはルートにリダイレクト */}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Box>
    </Box>
  )
}

export default App
