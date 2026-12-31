/**
 * VRM エクスポート機能
 * VRM を Uint8Array (バイナリ) としてエクスポートする
 */
import type { VRM } from '@pixiv/three-vrm'
import { MToonAtlasExporterPlugin } from '@webxr-jp/mtoon-atlas'
import { initBasisEncoder } from '@webxr-jp/texture-compression'
import { okAsync, ResultAsync } from 'neverthrow'
import { Scene } from 'three'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'
import { VRMExporterPlugin } from '../exporter'
import { createSparseMorphTargetPlugin } from '../exporter/sparse-morph-targets'
import type { ExportVRMError, ExportVRMOptions } from '../types'

/**
 * VRM をバイナリとしてエクスポートする
 *
 * KTX2 テクスチャ圧縮を行いたい場合は、事前に `optimizeModel(vrm, { textureCompression })`
 * を使用してください。`optimizeModel` で圧縮済みのテクスチャは、`exportVRM` に
 * `textureCompression` を指定しなくてもそのまま KTX2 バイナリとしてパススルー出力されます。
 *
 * @param vrm - エクスポート対象の VRM
 * @param options - エクスポートオプション
 * @returns ArrayBuffer (バイナリデータ) またはエラー
 *
 * @example
 * ```typescript
 * const result = await exportVRM(vrm)
 *
 * if (result.isOk()) {
 *   // ブラウザでダウンロード
 *   const blob = new Blob([result.value], { type: 'application/octet-stream' })
 *   const url = URL.createObjectURL(blob)
 *   // ...
 *
 *   // Node.js でファイル書き出し
 *   fs.writeFileSync('output.vrm', Buffer.from(result.value))
 * }
 * ```
 */
export function exportVRM(
  vrm: VRM,
  options: ExportVRMOptions = {},
): ResultAsync<ArrayBuffer, ExportVRMError> {
  const { binary = true, textureCompression } = options

  // テクスチャ圧縮が有効な場合、先に WASM エンコーダーを初期化
  const initPromise: ResultAsync<void, ExportVRMError> = textureCompression
    ? initBasisEncoder()
        .map(() => undefined)
        .mapErr((err) => ({
          type: 'EXPORT_FAILED' as const,
          message: `Basis WASM 初期化に失敗: ${err.message}`,
        }))
    : okAsync(undefined)

  return initPromise.andThen(() =>
    ResultAsync.fromPromise(
      new Promise<ArrayBuffer>((resolve, reject) => {
        // SpringBone を初期状態にリセット
        vrm.springBoneManager?.reset()
        vrm.springBoneManager?.setInitState()

        const exporter = new GLTFExporter()

        // モーフの差分を sparse accessor で書き出す
        exporter.register(createSparseMorphTargetPlugin)

        // MToonAtlasExporterPlugin を登録し、圧縮オプションを設定
        exporter.register((writer) => {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const plugin = new MToonAtlasExporterPlugin(writer as any)
          if (textureCompression) {
            plugin.setTextureCompressionOptions(textureCompression)
          }
          return plugin
        })

        let vrmPlugin: VRMExporterPlugin | null = null
        exporter.register((writer) => {
          const plugin = new VRMExporterPlugin(writer)
          plugin.setVRM(vrm)
          vrmPlugin = plugin
          return plugin
        })

        // vrm.scene の子要素を Scene に直接追加してエクスポート
        // VRMHumanoidRig と VRMExpression はランタイム専用なので除外
        const exportScene = new Scene()
        const children = [...vrm.scene.children].filter(
          (child) =>
            child.name !== 'VRMHumanoidRig' &&
            !child.name.startsWith('VRMExpression'),
        )
        children.forEach((child) => exportScene.add(child))

        exporter.parse(
          exportScene,
          (result) => {
            // エクスポート後、子要素を元の vrm.scene に戻す
            children.forEach((child) => vrm.scene.add(child))

            try {
              if (result instanceof ArrayBuffer) {
                resolve(result)
              } else {
                // JSON 出力の場合
                const jsonString = JSON.stringify(result)
                const encoder = new TextEncoder()
                resolve(encoder.encode(jsonString).buffer as ArrayBuffer)
              }
            } catch (err) {
              reject(err)
            }
          },
          (error) => {
            // エラー時も子要素を元に戻す
            children.forEach((child) => vrm.scene.add(child))
            // エラー時はafterParseが呼ばれず、beforeParseで退避した
            // 実行時userDataが復元されないため明示的に復元する
            vrmPlugin?.restoreRuntimeUserData()
            reject(error)
          },
          {
            binary,
            trs: false,
            onlyVisible: true,
          },
        )
      }),
      (error): ExportVRMError => ({
        type: 'EXPORT_FAILED',
        message: `Failed to export VRM: ${String(error)}`,
      }),
    ),
  )
}
