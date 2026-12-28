//! Leitura de DWG para o CAD-WEB: recebe os bytes do arquivo e devolve um DXF ASCII, que segue para o
//! importador de DXF (`@cad-web/cad-io`). A decodificação do DWG é da biblioteca acadrust (MPL-2.0).

use acadrust::notification::NotificationType;
use acadrust::types::DxfVersion;
use acadrust::{CadDocument, DwgReader, DxfWriter};
use std::io::Cursor;
use wasm_bindgen::prelude::*;

const MAX_WARNINGS: usize = 20;

#[wasm_bindgen]
pub struct Conversion {
    dxf: Vec<u8>,
    version: String,
    warnings: Vec<String>,
}

#[wasm_bindgen]
impl Conversion {
    /// Versão do DWG de origem (AC1009, AC1021...).
    #[wasm_bindgen(getter)]
    pub fn version(&self) -> String {
        self.version.clone()
    }

    /// O que a biblioteca não conseguiu ler.
    #[wasm_bindgen(getter)]
    pub fn warnings(&self) -> Vec<String> {
        self.warnings.clone()
    }

    /// Entrega os bytes do DXF (uma única vez, sem cópia extra).
    #[wasm_bindgen(js_name = takeDxf)]
    pub fn take_dxf(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.dxf)
    }
}

#[wasm_bindgen]
pub fn convert(bytes: Vec<u8>) -> Result<Conversion, JsError> {
    let mut document = DwgReader::from_stream(Cursor::new(bytes))
        .read()
        .map_err(|error| JsError::new(&error.to_string()))?;

    apply_header_dimension_variables(&mut document);

    let dxf = DxfWriter::new(&document)
        .write_to_vec()
        .map_err(|error| JsError::new(&error.to_string()))?;

    let mut warnings: Vec<String> = Vec::new();

    for notification in document.notifications.iter() {
        let relevant = matches!(
            notification.notification_type,
            NotificationType::NotImplemented | NotificationType::NotSupported | NotificationType::Error
        );

        if relevant && warnings.len() < MAX_WARNINGS && !warnings.contains(&notification.message) {
            warnings.push(notification.message.clone());
        }
    }

    Ok(Conversion {
        version: format!("{:?}", document.version),
        dxf,
        warnings,
    })
}

/// No R11/R12 a biblioteca lê só os nomes dos estilos de cota: os valores ficam os padrões dela. As variáveis
/// DIM* do cabeçalho (o estilo corrente do desenho) passam para os estilos, para a cota manter texto, traço e
/// fator de escala. No R13 em diante os estilos vêm do próprio arquivo e nada é alterado.
fn apply_header_dimension_variables(document: &mut CadDocument) {
    if document.version > DxfVersion::AC1009 {
        return;
    }

    let header = document.header.clone();

    for style in document.dim_styles.iter_mut() {
        style.dimscale = header.dim_scale;
        style.dimasz = header.dim_arrow_size;
        style.dimexo = header.dim_ext_line_offset;
        style.dimexe = header.dim_ext_line_extension;
        style.dimtxt = header.dim_text_height;
        style.dimtsz = header.dim_tick_size;
        style.dimlfac = header.dim_linear_scale;
        style.dimzin = header.dim_zero_suppression;
        style.dimpost = header.dim_post.clone();
        // O R12 não tem DIMDEC: a cota usa a precisão de unidades do desenho (LUPREC).
        style.dimdec = header.linear_unit_precision;
    }
}
