// vite の ?raw（ファイルを文字列として読み込む）の型。import を持たないファイルに置く（置くと宣言が効かないため）
declare module '*?raw' {
  const content: string;
  export default content;
}
