import {
  ToolRegistry,
  SelectTool,
  LineTool,
  PolylineTool,
  RectangleTool,
  ViewportTool,
  CircleTool,
  ArcTool,
  EllipseTool,
  EllipseArcTool,
  TextTool,
  HatchTool,
  GradeLineTool,
  SplineTool,
  InsertTool,
  InsertImageTool,
  ImageClipTool,
  BlockClipTool,
  BlockTool,
  BlockBasePointTool,
  MoveTool,
  MirrorTool,
  RotateTool,
  ScaleTool,
  StretchTool,
  OffsetTool,
  TrimTool,
  ExtendTool,
  FilletTool,
  ChamferTool,
  ArrayTool,
  ArrayPolarTool,
  PathArrayTool,
  ExplodeTool,
  AttributeDefinitionTool,
  EraseTool,
  DimLinearTool,
  DimAlignedTool,
  DimRadiusTool,
  DimDiameterTool,
  DimAngularTool,
  LevelMarkTool,
  SlopeMarkTool,
  CoordinateTableTool,
  MultiLeaderTool,
  MultiLeaderEditTool,
  GridTableTool
} from "@cad-web/cad-tools";

export function createWebToolRegistry(): ToolRegistry {
  const registry = new ToolRegistry();

  registry.register(new SelectTool());
  registry.register(new LineTool());
  registry.register(new PolylineTool());
  registry.register(new RectangleTool());
  registry.register(new ViewportTool());
  registry.register(new GradeLineTool());
  registry.register(new CircleTool());
  registry.register(new ArcTool());
  registry.register(new EllipseTool());
  registry.register(new EllipseArcTool());
  registry.register(new TextTool());
  registry.register(new HatchTool());
  registry.register(new SplineTool());
  registry.register(new InsertTool());
  registry.register(new InsertImageTool());
  registry.register(new ImageClipTool());
  registry.register(new BlockClipTool());
  registry.register(new BlockTool());
  registry.register(new BlockBasePointTool());
  registry.register(new MoveTool());
  registry.register(new MirrorTool());
  registry.register(new RotateTool());
  registry.register(new ScaleTool());
  registry.register(new StretchTool());
  registry.register(new OffsetTool());
  registry.register(new TrimTool());
  registry.register(new ExtendTool());
  registry.register(new FilletTool());
  registry.register(new ChamferTool());
  registry.register(new ArrayTool());
  registry.register(new ArrayPolarTool());
  registry.register(new PathArrayTool());
  registry.register(new ExplodeTool());
  registry.register(new ExplodeTool("burst"));
  registry.register(new AttributeDefinitionTool());
  registry.register(new EraseTool());
  registry.register(new DimLinearTool());
  registry.register(new DimAlignedTool());
  registry.register(new DimRadiusTool());
  registry.register(new DimDiameterTool());
  registry.register(new DimAngularTool());
  registry.register(new LevelMarkTool());
  registry.register(new SlopeMarkTool());
  registry.register(new CoordinateTableTool());
  registry.register(new MultiLeaderTool());
  registry.register(new MultiLeaderEditTool("add"));
  registry.register(new MultiLeaderEditTool("remove"));
  registry.register(new GridTableTool());

  return registry;
}
