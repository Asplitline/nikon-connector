//! 认出 ImageCaptureCore 回调里的应答和数据。

const HEADER: usize = 12;
const DATA: [u8; 2] = 2_u16.to_le_bytes();
const RESPONSE: [u8; 2] = 3_u16.to_le_bytes();

/// 应答最多 5 个参数。
const MAX_RESPONSE: usize = HEADER + 5 * 4;

fn is_container(bytes: &[u8], kind: [u8; 2]) -> bool {
    bytes.len() >= HEADER
        && u32::try_from(bytes.len()).is_ok_and(|length| bytes[..4] == length.to_le_bytes())
        && bytes[4..6] == kind
}

/// 回调给两块数据，文档没说清哪块是应答，也有人见过数据带着容器头；
/// 按内容认，返回（应答，数据负载）。
pub(super) fn split<'a>(
    command: &[u8],
    first: &'a [u8],
    second: &'a [u8],
) -> Option<(&'a [u8], &'a [u8])> {
    let is_response = |bytes: &[u8]| bytes.len() <= MAX_RESPONSE && is_container(bytes, RESPONSE);
    // 头文件里第二块叫 ptpResponseData，两块都像应答时信它。
    let (response, data) = if is_response(second) {
        (second, first)
    } else if is_response(first) {
        (first, second)
    } else {
        return None;
    };
    let framed = is_container(data, DATA) && data[6..8] == command[6..8];
    Some((response, if framed { &data[HEADER..] } else { data }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn container(kind: [u8; 2], code: u16, transaction: u32, payload: &[u8]) -> Vec<u8> {
        let mut bytes = ((HEADER + payload.len()) as u32).to_le_bytes().to_vec();
        bytes.extend(kind);
        bytes.extend(code.to_le_bytes());
        bytes.extend(transaction.to_le_bytes());
        bytes.extend(payload);
        bytes
    }

    #[test]
    fn 按内容认出哪块是应答() {
        let command = container(1_u16.to_le_bytes(), 0x1009, 5, &[]);
        // ImageCaptureCore 会改事务号，不能拿它来认。
        let response = container(RESPONSE, 0x2001, 77, &[]);
        let framed = container(DATA, 0x1009, 77, b"abc");
        let expected = Some((response.as_slice(), b"abc".as_slice()));
        assert_eq!(split(&command, b"abc", &response), expected);
        assert_eq!(split(&command, &response, b"abc"), expected);
        assert_eq!(split(&command, &framed, &response), expected);
        assert_eq!(split(&command, b"abc", b""), None);
    }
}
